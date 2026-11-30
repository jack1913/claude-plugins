import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { PuppetError, main, parseBgId } from "../skills/puppet-master/scripts/puppet.mjs";
import { agent, fixture, makeDeps } from "./helpers.mjs";

const BG_STDOUT = fixture("bg-stdout.txt");
const CAPTURED_ID = "573b7648";

// The fake answers `git rev-parse` with `toplevel`, and `--bg` by "starting" `fresh`:
// it prints the captured stdout (with fresh's id) and adds fresh to `agents --json`.
function spawnSetup({ live = [], toplevel = "C:\\Work\\Repo", bg } = {}) {
  const fresh = agent("w9", 9);
  const t = makeDeps({
    agents: [...live],
    handler(args, opts, calls) {
      const call = calls.at(-1);
      if (call.cmd === "git") return { stdout: `${toplevel}\n` };
      if (args[0] === "--bg") {
        if (bg) return bg(args);
        t.deps.agents.push(fresh);
        return { stdout: BG_STDOUT.replaceAll(CAPTURED_ID, fresh.id) };
      }
      return undefined;
    },
  });
  t.deps.platform = "win32";
  t.fresh = fresh;
  // A brief built from the template ends in its keep line; a blank text stays blank.
  t.brief = (text, { end = true } = {}) => {
    const p = path.join(t.dir, "brief.md");
    fs.writeFileSync(p, end && text.trim() ? `${text}\n${WORKER_END}\n` : text);
    return p;
  };
  return t;
}

const WORKER_END = "<!-- end of the puppet-master worker brief: keep this line -->";

const bgCalls = (t) => t.calls.filter((c) => c.args[0] === "--bg");

test("parseBgId reads the captured --bg output", () => {
  assert.equal(parseBgId(BG_STDOUT), CAPTURED_ID);
  assert.throws(() => parseBgId("something else"), PuppetError);
});

test("parseBgId reads the id from coloured --bg output", () => {
  assert.equal(parseBgId(fixture("bg-stdout-color.txt")), CAPTURED_ID);
});

test("launches claude --bg --name with the brief verbatim", async () => {
  const t = spawnSetup();
  try {
    const brief = 'Say "quotes"\nand keep %PATH% as is';
    assert.equal(await main(["spawn", "w9", "C:\\work\\repo", t.brief(brief), "--effort", "high"], t.deps), 0);
    const [call] = bgCalls(t);
    assert.equal(call.cmd, "claude");
    assert.deepEqual(call.args, ["--bg", "--name", "w9", "--model", "sonnet", "--effort", "high", `${brief}\n${WORKER_END}\n`]);
    assert.equal(call.opts.cwd, "C:\\work\\repo");
    assert.deepEqual(t.out, [
      "standing rules NOT checked: no board file in the mod folder",
      `spawned w9 id=${t.fresh.id} in C:\\Work\\Repo (model sonnet, effort high)`,
    ]);
  } finally {
    t.cleanup();
  }
});

test("records id and sessionId", async () => {
  const t = spawnSetup();
  try {
    assert.equal(await main(["spawn", "w9", "C:\\work\\repo", t.brief("job"), "--effort", "high"], t.deps), 0);
    const rec = t.readRegistry().workers.w9;
    assert.equal(rec.id, t.fresh.id);
    assert.equal(rec.sessionId, t.fresh.sessionId);
    assert.equal(rec.checkout, "C:\\Work\\Repo");
    assert.ok(rec.cwd);
  } finally {
    t.cleanup();
  }
});

test("refuses a second live worker in the same checkout", async () => {
  const other = agent("editor", 1);
  const t = spawnSetup({ live: [other] });
  try {
    t.writeRegistry({
      workers: {
        editor: { id: other.id, sessionId: other.sessionId, cwd: "C:\\Work\\Repo", checkout: "C:\\Work\\Repo" },
      },
    });
    assert.equal(await main(["spawn", "w9", "c:\\work\\repo\\sub", t.brief("job"), "--effort", "high"], t.deps), 1);
    assert.match(t.err.join("\n"), /editor/);
    assert.equal(bgCalls(t).length, 0);
  } finally {
    t.cleanup();
  }
});

test("a stale record does not lock", async () => {
  const t = spawnSetup();
  try {
    t.writeRegistry({
      workers: {
        editor: { id: "deadbeef", sessionId: "dead-sid", cwd: "C:\\Work\\Repo", checkout: "C:\\Work\\Repo" },
      },
    });
    assert.equal(await main(["spawn", "w9", "C:\\work\\repo", t.brief("job"), "--effort", "high"], t.deps), 0);
    assert.deepEqual(Object.keys(t.readRegistry().workers), ["w9"]);
  } finally {
    t.cleanup();
  }
});

test("refuses a live name clash", async () => {
  const t = spawnSetup({ live: [agent("w9", 5)] });
  try {
    assert.equal(await main(["spawn", "w9", "C:\\work\\repo", t.brief("job"), "--effort", "high"], t.deps), 2);
    assert.equal(bgCalls(t).length, 0);
  } finally {
    t.cleanup();
  }
});

test("rejects a name outside [A-Za-z0-9._-]", async () => {
  const t = spawnSetup();
  try {
    assert.equal(await main(["spawn", "bad name", "C:\\work\\repo", t.brief("job"), "--effort", "high"], t.deps), 2);
    assert.equal(t.calls.length, 0);
  } finally {
    t.cleanup();
  }
});

test("refuses a brief that lacks the template's last line, and starts nothing (carcare P-20261106-2, 2026-11-06 F-24/F-25)", async () => {
  const t = spawnSetup();
  try {
    const common = "You are lane W. Read build-common.md first.";
    assert.equal(await main(["spawn", "w9", "C:\\work\\repo", t.brief(common, { end: false }), "--effort", "high"], t.deps), 2);
    assert.match(t.err.join("\n"), /does not end with the template's last line .*worker-brief\.md/);
    const mid = t.brief(`${WORKER_END}\nmore text after it`, { end: false });
    assert.equal(await main(["spawn", "w9", "C:\\work\\repo", mid, "--effort", "high"], t.deps), 2);
    assert.equal(bgCalls(t).length, 0);
  } finally {
    t.cleanup();
  }
});

test("accepts the analyst brief's last line too", async () => {
  const t = spawnSetup();
  try {
    const p = t.brief("analyst job\n<!-- end of the puppet-master analyst brief: keep this line -->\n", { end: false });
    assert.equal(await main(["spawn", "w9", "C:\\work\\repo", p, "--effort", "high"], t.deps), 0);
  } finally {
    t.cleanup();
  }
});

test("rejects a missing or empty brief file", async () => {
  const t = spawnSetup();
  try {
    const missing = path.join(t.dir, "nope.md");
    assert.equal(await main(["spawn", "w9", "C:\\work\\repo", missing, "--effort", "high"], t.deps), 2);
    assert.equal(await main(["spawn", "w9", "C:\\work\\repo", t.brief("  \n"), "--effort", "high"], t.deps), 2);
    assert.equal(t.calls.length, 0);
  } finally {
    t.cleanup();
  }
});

test("rejects a brief over 30000 characters", async () => {
  const t = spawnSetup();
  try {
    assert.equal(await main(["spawn", "w9", "C:\\work\\repo", t.brief("x".repeat(30001)), "--effort", "high"], t.deps), 2);
    assert.equal(t.calls.length, 0);
  } finally {
    t.cleanup();
  }
});

test("--bg failure is loud", async () => {
  const t = spawnSetup({ bg: () => ({ code: 1, stderr: "workspace not trusted" }) });
  try {
    assert.equal(await main(["spawn", "w9", "C:\\work\\repo", t.brief("job"), "--effort", "high"], t.deps), 1);
    assert.match(t.err.join("\n"), /workspace not trusted/);
    assert.equal(fs.existsSync(t.deps.env.PUPPET_STATE), false);
  } finally {
    t.cleanup();
  }
});

function gitSetup(gitAnswer) {
  const t = spawnSetup();
  const handler = t.deps.run;
  t.deps.run = (cmd, args, opts) => (cmd === "git" ? (t.calls.push({ cmd, args, opts }), gitAnswer) : handler(cmd, args, opts));
  return t;
}

test("outside a git repository the checkout is the cwd", async () => {
  const t = gitSetup({ code: 128, stdout: "", stderr: "fatal: not a git repository (or any of the parent directories): .git" });
  try {
    assert.equal(await main(["spawn", "w9", "C:\\work\\plain", t.brief("job"), "--effort", "high"], t.deps), 0);
    assert.equal(t.readRegistry().workers.w9.checkout, "C:\\work\\plain");
  } finally {
    t.cleanup();
  }
});

test("any other git failure is loud", async () => {
  const answers = [
    { code: 128, stdout: "", stderr: "fatal: detected dubious ownership in repository" },
    { code: 1, stdout: "", stderr: "", error: Object.assign(new Error("spawnSync git ENOENT"), { code: "ENOENT" }) },
  ];
  for (const answer of answers) {
    const t = gitSetup(answer);
    try {
      assert.equal(await main(["spawn", "w9", "C:\\work\\repo", t.brief("job"), "--effort", "high"], t.deps), 1);
      assert.match(t.err.join("\n"), /git/);
      assert.equal(bgCalls(t).length, 0);
    } finally {
      t.cleanup();
    }
  }
});

test("--tier creative passes --model opus --effort high before the brief, and records the tier", async () => {
  const t = spawnSetup();
  try {
    assert.equal(await main(["spawn", "w9", "C:\\work\\repo", t.brief("job"), "--tier", "creative"], t.deps), 0);
    assert.deepEqual(bgCalls(t)[0].args, ["--bg", "--name", "w9", "--model", "opus", "--effort", "high", `job\n${WORKER_END}\n`]);
    assert.match(t.out.at(-1), /\(model opus, effort high\)$/);
    assert.equal(t.readRegistry().workers.w9.tier, "creative");
  } finally {
    t.cleanup();
  }
});

test("--tier mechanical passes a non-Opus alias at medium", async () => {
  const t = spawnSetup();
  try {
    assert.equal(await main(["spawn", "w9", "C:\\work\\repo", t.brief("job"), "--tier", "mechanical"], t.deps), 0);
    assert.deepEqual(bgCalls(t)[0].args, ["--bg", "--name", "w9", "--model", "sonnet", "--effort", "medium", `job\n${WORKER_END}\n`]);
  } finally {
    t.cleanup();
  }
});

test("explicit --model and --effort win over the tier", async () => {
  const t = spawnSetup();
  try {
    const args = ["spawn", "w9", "C:\\work\\repo", t.brief("job"), "--tier", "creative", "--model", "fable", "--effort", "max"];
    assert.equal(await main(args, t.deps), 0);
    assert.deepEqual(bgCalls(t)[0].args, ["--bg", "--name", "w9", "--model", "fable", "--effort", "max", `job\n${WORKER_END}\n`]);
  } finally {
    t.cleanup();
  }
});

// The user, 2026-11-24: "default level is sonnet medium for workers, changable for
// design/creative tasks, and only master starts with opus high".
test("no tier, model or effort starts the worker on the default: sonnet at medium", async () => {
  const t = spawnSetup();
  try {
    assert.equal(await main(["spawn", "w9", "C:\\work\\repo", t.brief("job")], t.deps), 0);
    assert.deepEqual(bgCalls(t)[0].args, ["--bg", "--name", "w9", "--model", "sonnet", "--effort", "medium", `job\n${WORKER_END}\n`]);
    assert.match(t.out.at(-1), /\(model sonnet, effort medium\)$/);
  } finally {
    t.cleanup();
  }
});

test("--effort alone keeps the default model sonnet; --model alone keeps the default effort medium", async () => {
  const t = spawnSetup();
  try {
    assert.equal(await main(["spawn", "w9", "C:\\work\\repo", t.brief("job"), "--effort", "high"], t.deps), 0);
    assert.deepEqual(bgCalls(t)[0].args, ["--bg", "--name", "w9", "--model", "sonnet", "--effort", "high", `job\n${WORKER_END}\n`]);
  } finally {
    t.cleanup();
  }
  const u = spawnSetup();
  try {
    assert.equal(await main(["spawn", "w9", "C:\\work\\repo", u.brief("job"), "--model", "haiku"], u.deps), 0);
    assert.deepEqual(bgCalls(u)[0].args, ["--bg", "--name", "w9", "--model", "haiku", "--effort", "medium", `job\n${WORKER_END}\n`]);
  } finally {
    u.cleanup();
  }
});

test("an --effort outside the CLI's levels and an unknown tier are usage errors", async () => {
  const t = spawnSetup();
  try {
    assert.equal(await main(["spawn", "w9", "C:\\work\\repo", t.brief("job"), "--effort", "huge"], t.deps), 2);
    assert.equal(await main(["spawn", "w9", "C:\\work\\repo", t.brief("job"), "--tier", "fast"], t.deps), 2);
    assert.equal(bgCalls(t).length, 0);
  } finally {
    t.cleanup();
  }
});

// ---- the page's standing rules (tasks.js standing[]) bind a worker's brief (T106 C6) ----

const RULES = ["Never create or name a temp plans folder.", "Linked questions are one task, one at a time."];

function boardWith(t, dashBody) {
  const dir = path.join(t.dir, "board");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "tasks.js"), `window.DASH = { tasks: [], asks: [], ${dashBody} };\n`);
  return dir;
}
const withRules = (rules) => `- **Standing rules from the user:** ${rules.join(" ")}\nrest of the brief`;

test("spawn refuses a worker brief that lacks the page's standing rules", async () => {
  const t = spawnSetup();
  try {
    const board = boardWith(t, `standing: ${JSON.stringify(RULES)}`);
    assert.equal(await main(["spawn", "w9", "C:\work\repo", t.brief("job with no rules"), "--board", board], t.deps), 2);
    assert.match(t.err.join("\n"), /lacks the page's standing rules/);
    assert.match(t.err.join("\n"), /no "Standing rules from the user:" line/);
    assert.match(t.err.join("\n"), /Never create or name a temp plans folder/);
    // the line is there, one rule is not
    assert.equal(await main(["spawn", "w9", "C:\work\repo", t.brief(withRules([RULES[0]])), "--board", board], t.deps), 2);
    assert.match(t.err.join("\n"), /missing "Linked questions are one task, one at a time\."/);
    assert.doesNotMatch(t.err.at(-1), /missing "Never create/);
    assert.equal(bgCalls(t).length, 0);
  } finally {
    t.cleanup();
  }
});

test("spawn takes a worker brief that carries every standing rule, whitespace and case aside", async () => {
  const t = spawnSetup();
  try {
    const board = boardWith(t, `standing: ${JSON.stringify(RULES)}`);
    const lines = withRules([RULES[0].toUpperCase(), RULES[1].replace(/ /g, "  ")]);
    assert.equal(await main(["spawn", "w9", "C:\work\repo", t.brief(lines), "--board", board], t.deps), 0);
    assert.equal(bgCalls(t).length, 1);
    assert.ok(!t.out.some((l) => l.includes("NOT checked")));
  } finally {
    t.cleanup();
  }
});

test("the analyst's brief is not held to the standing rules", async () => {
  const t = spawnSetup();
  try {
    const board = boardWith(t, `standing: ${JSON.stringify(RULES)}`);
    const p = path.join(t.dir, "analyst.md");
    fs.writeFileSync(p, "analyst job\n<!-- end of the puppet-master analyst brief: keep this line -->\n");
    assert.equal(await main(["spawn", "w9", "C:\work\repo", p, "--board", board], t.deps), 0);
  } finally {
    t.cleanup();
  }
});

test("a page with no standing[] list is said plainly, not checked silently", async () => {
  const t = spawnSetup();
  try {
    const board = boardWith(t, "days: []");
    assert.equal(await main(["spawn", "w9", "C:\work\repo", t.brief("job"), "--board", board], t.deps), 0);
    assert.match(t.out[0], /standing rules NOT checked: .*has no standing\[\] list/);
  } finally {
    t.cleanup();
  }
});

test("an unreadable tasks.js is an error, not a skipped check", async () => {
  const t = spawnSetup();
  try {
    assert.equal(await main(["spawn", "w9", "C:\work\repo", t.brief("job"), "--board", path.join(t.dir, "nowhere")], t.deps), 1);
    assert.match(t.err.join("\n"), /cannot read .*tasks\.js/);
    assert.equal(bgCalls(t).length, 0);
  } finally {
    t.cleanup();
  }
});

test("without --board the page is the one the mod's board file names", async () => {
  const t = spawnSetup();
  try {
    const board = boardWith(t, `standing: ${JSON.stringify(RULES)}`);
    const mod = path.join(t.dir, "puppet-master", "mod", "board");
    fs.mkdirSync(mod, { recursive: true });
    fs.writeFileSync(path.join(mod, "s1.json"), JSON.stringify({ dir: board }));
    assert.equal(await main(["spawn", "w9", "C:\work\repo", t.brief("job")], t.deps), 2);
    assert.match(t.err.join("\n"), /lacks the page's standing rules/);
  } finally {
    t.cleanup();
  }
});
