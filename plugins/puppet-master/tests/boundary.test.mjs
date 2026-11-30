// T102 C1 (T90 Job 1): a worker's busy/idle reads `status` before `state`; clear, compact and switch
// wait for idle, then refuse and name the next step; a mod timeout after the mod took the request
// says "taken, not acked" and offers no paste line; the analyst refusal names the handover order;
// `list` ends with an idle / queued footer. A scripted `sleep` plays the clock and the mod.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { main, workerState } from "../skills/puppet-master/scripts/puppet.mjs";
import { agent, fixture, makeDeps } from "./helpers.mjs";

const NOW = new Date("2026-06-01T00:00:00Z");
const NONCE = "n0nce003";

test("workerState reads status before state", () => {
  // a background row: `state` is the job's, and stays "working" while `status` has gone idle
  assert.equal(workerState({ kind: "background", pid: 1, state: "working", status: "idle" }), "idle");
  assert.equal(workerState({ kind: "background", pid: 1, state: "done", status: "busy" }), "busy");
  // an interactive window carries `status` alone
  assert.equal(workerState({ kind: "interactive", status: "idle" }), "idle");
  assert.equal(workerState({ kind: "interactive", status: "busy" }), "busy");
  // `state` only when `status` is missing or not one of busy, idle, waiting
  assert.equal(workerState({ kind: "background", pid: 1, state: "working" }), "working");
  assert.equal(workerState({ kind: "background", pid: 1, state: "blocked", status: "odd" }), "blocked");
  // a dialog and a gone process still win
  assert.equal(workerState({ kind: "background", pid: 1, state: "done", status: "waiting" }), "waiting");
  assert.equal(workerState({ kind: "background", state: "working", status: "idle" }), "dead");
});

function setup({ state = "working", status = "busy", mod, heartbeat = {} } = {}) {
  const w = agent("w1", 1, { state, status });
  const t = makeDeps({ agents: [w], now: () => NOW });
  t.w = w;
  t.modDir = path.join(t.dir, "mod");
  t.deps.env.PUPPET_MOD_DIR = t.modDir;
  t.deps.nonce = () => NONCE;
  t.sleeps = 0;
  t.deps.sleep = async () => {
    t.sleeps++;
    if (mod) mod(t);
  };
  t.transcript = t.writeTranscript(w.sessionId, fixture("transcript-compact-after.jsonl").split(/\r?\n/).slice(0, 2).join("\n") + "\n");
  t.writeRegistry({
    workers: { w1: { id: w.id, sessionId: w.sessionId, cwd: "/work/repo", checkout: "/work/repo", kind: "background", role: "worker", job: "the job", jobState: "done" } },
  });
  t.put = (kind, name, value) => {
    const f = path.join(t.modDir, kind, `${name}.json`);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, typeof value === "string" ? value : JSON.stringify(value));
  };
  t.get = (kind, name) => {
    const f = path.join(t.modDir, kind, `${name}.json`);
    return fs.existsSync(f) ? fs.readFileSync(f, "utf8") : undefined;
  };
  t.put("heartbeat", w.sessionId, { sessionId: w.sessionId, beat: NOW.getTime() - 1000, mode: "ask", enabled: true, source: "optin", role: "worker", override: null, ...heartbeat });
  t.ack = (body) => t.put("acks", NONCE, { nonce: NONCE, ...body });
  return t;
}

const goIdle = (t) => {
  t.deps.agents = [{ ...t.w, state: "working", status: "idle" }];
};

test("compact waits for a worker that goes idle, then runs", async () => {
  const t = setup({
    mod: (x) => {
      if (x.sleeps === 2) goIdle(x);
      if (x.sleeps >= 3 && x.get("requests", x.w.sessionId)) {
        fs.appendFileSync(x.transcript, `${JSON.stringify({ type: "system", subtype: "compact_boundary", isSidechain: false, timestamp: "2026-06-01T00:00:05.000Z", compactMetadata: { trigger: "manual", preTokens: 5, postTokens: 1 } })}\n`);
        x.ack({ ok: true, outcome: "compacted", tokensBefore: 5, tokensAfter: 1 });
      }
    },
  });
  try {
    assert.equal(await main(["compact", "w1", "focus"], t.deps), 0, t.err.join("\n"));
    assert.match(t.out[0], /^compacted w1: 5→1 tokens/);
    assert.ok(t.sleeps >= 3);
  } finally {
    t.cleanup();
  }
});

test("clear, compact and switch wait about 90 s for idle, then refuse and name the next step", async () => {
  for (const [argv, verb] of [
    [["clear", "w1"], "clearing"],
    [["compact", "w1", "focus"], "compacting"],
    [["switch", "w1", "--tier", "mechanical"], "switching"],
  ]) {
    const t = setup();
    try {
      assert.equal(await main(argv, t.deps), 1, argv.join(" "));
      const msg = t.err.join("\n");
      assert.match(msg, new RegExp(`not at a task boundary \\(state busy\\); not ${verb} it`), msg);
      assert.match(msg, /waited 90 s for it to go idle/, msg);
      assert.match(msg, /Next: /, msg);
      assert.equal(t.sleeps, 90, argv.join(" "));
      assert.equal(t.get("requests", t.w.sessionId), undefined);
    } finally {
      t.cleanup();
    }
  }
});

test("a session parked on a dialog is refused at once, with no wait", async () => {
  const t = setup({ state: "done", status: "waiting" });
  try {
    assert.equal(await main(["clear", "w1"], t.deps), 1);
    assert.match(t.err.join("\n"), /waiting on a dialog/);
    assert.equal(t.sleeps, 0);
  } finally {
    t.cleanup();
  }
});

test("a mod that took the request but never acked: taken, not acked, and no paste line", async () => {
  const t = setup({
    state: "done",
    status: "idle",
    // the mod blanks the request file when it takes it, and then says nothing
    mod: (x) => x.put("requests", x.w.sessionId, "{}"),
  });
  try {
    assert.equal(await main(["compact", "w1", "focus"], t.deps), 1);
    const msg = t.err.join("\n");
    assert.match(msg, /taken by the mod, not acked in 90 s/, msg);
    assert.match(msg, /may have run: check /, msg);
    assert.doesNotMatch(msg, /Fallback|withdrawn|to paste/, msg);
  } finally {
    t.cleanup();
  }
});

test("a mod that never took the request: the request is withdrawn, with the paste line", async () => {
  const t = setup({ state: "done", status: "idle" });
  try {
    assert.equal(await main(["compact", "w1", "focus"], t.deps), 1);
    const msg = t.err.join("\n");
    assert.match(msg, /the request was withdrawn\. Fallback: /, msg);
    assert.equal(t.get("requests", t.w.sessionId).trim(), "{}");
  } finally {
    t.cleanup();
  }
});

test("a second analyst is refused with the handover order", async () => {
  const mk = (n) => agent(`u${n}`, n, { kind: "interactive", id: undefined, state: undefined, status: "idle", cwd: "C:\\Work\\Repo" });
  const t = makeDeps({
    agents: [mk(1), mk(2)],
    handler: (args, opts, calls) => (calls.at(-1).cmd === "git" ? { stdout: "C:\\Work\\Repo\n" } : undefined),
  });
  t.deps.platform = "win32";
  try {
    assert.equal(await main(["adopt", "u1", "--role", "analyst"], t.deps), 0, t.err.join("\n"));
    assert.equal(await main(["adopt", "u2", "--role", "analyst"], t.deps), 1);
    assert.match(t.err.join("\n"), /u1 is already the analyst; hand over in this order: `adopt u1 --role worker` first, then `adopt u2 --role analyst`/);
  } finally {
    t.cleanup();
  }
});

test("list ends with the idle sessions and the tasks queued on the page", async () => {
  const idle = agent("w1", 1, { state: "working", status: "idle" });
  const busy = agent("w2", 2, { state: "working", status: "busy" });
  const t = makeDeps({ agents: [idle, busy] });
  try {
    t.deps.env.PUPPET_MOD_DIR = path.join(t.dir, "mod");
    // the board file the mod reads names the board folder; its tasks.js holds the queued tasks
    const board = path.join(t.dir, "board");
    fs.mkdirSync(board);
    fs.writeFileSync(
      path.join(board, "tasks.js"),
      'window.DASH = { tasks: [ { id: "T1", status: "queued" }, { id: "T2", status: "done" }, { id: "T7", status: "queued" } ] };\n',
    );
    fs.mkdirSync(path.join(t.dir, "mod", "board"), { recursive: true });
    fs.writeFileSync(path.join(t.dir, "mod", "board", "s1.json"), JSON.stringify({ dir: board, port: 8747 }));
    t.writeRegistry({
      workers: {
        w1: { id: idle.id, sessionId: idle.sessionId, cwd: "/x", checkout: "/x", kind: "background", role: "worker", job: null, jobState: "clean" },
        w2: { id: busy.id, sessionId: busy.sessionId, cwd: "/x", checkout: "/x", kind: "background", role: "worker", job: "j", jobState: "active" },
      },
    });
    t.writeTranscript(idle.sessionId, fixture("transcript-usage-sum.jsonl"));
    t.writeTranscript(busy.sessionId, fixture("transcript-usage-sum.jsonl"));
    assert.equal(await main(["list"], t.deps), 0, t.err.join("\n"));
    assert.equal(t.out.at(-1), "idle: w1; queued on the page: T1, T7");
    // --json stays one object per line, with no footer
    t.out.length = 0;
    assert.equal(await main(["list", "--json"], t.deps), 0);
    for (const l of t.out) assert.doesNotThrow(() => JSON.parse(l));
  } finally {
    t.cleanup();
  }
});

test("list footer says so when no board file names the page", async () => {
  const idle = agent("w1", 1, { state: "done", status: "idle" });
  const t = makeDeps({ agents: [idle] });
  try {
    t.deps.env.PUPPET_MOD_DIR = path.join(t.dir, "mod");
    t.writeRegistry({ workers: { w1: { id: idle.id, sessionId: idle.sessionId, cwd: "/x", checkout: "/x", kind: "background", role: "worker", job: null, jobState: "clean" } } });
    t.writeTranscript(idle.sessionId, fixture("transcript-usage-sum.jsonl"));
    assert.equal(await main(["list"], t.deps), 0, t.err.join("\n"));
    assert.equal(t.out.at(-1), "idle: w1; queued on the page: unknown (no board file in the mod folder)");
  } finally {
    t.cleanup();
  }
});
