// The board verbs (T106 C7): puppet board ask|answer|task|report write a tasks.js FIXTURE in a temp folder.
// No test touches a live page.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

import { main } from "../skills/puppet-master/scripts/puppet.mjs";
import { FIXTURES, makeDeps } from "./helpers.mjs";

function setup() {
  const t = makeDeps({});
  const board = path.join(t.dir, "board");
  fs.mkdirSync(board);
  fs.copyFileSync(path.join(FIXTURES, "board-tasks.js"), path.join(board, "tasks.js"));
  t.board = board;
  t.run = (...args) => main(["board", ...args, "--board", board, "--at", "11-30 12:00"], t.deps);
  t.dash = () => {
    const sandbox = { window: {} };
    vm.runInNewContext(fs.readFileSync(path.join(board, "tasks.js"), "utf8"), sandbox);
    return JSON.parse(JSON.stringify(sandbox.window.DASH)); // out of the vm realm, so deepEqual compares plain objects
  };
  t.text = () => fs.readFileSync(path.join(board, "tasks.js"), "utf8");
  return t;
}

test("ask takes the next A-id from the page, not from the caller", async () => {
  const t = setup();
  try {
    assert.equal(await t.run("ask", "--task", "T5", "--question", "Is the changelog final?", "--options", "Yes|No", "--recommend", "Yes"), 0);
    const d = t.dash();
    assert.equal(d.asks[0].id, "A10");
    assert.deepEqual(d.asks[0], { id: "A10", task: "T5", state: "open", asked: "11-30 12:00", question: "Is the changelog final?", options: ["Yes", "No"], facts: [], recommend: "Yes" });
    assert.equal(d.tasks.find((x) => x.id === "T5").sub[0], "A10 ASKED 11-30: Is the changelog final?");
    assert.ok(t.out.includes("asked A10 on T5"));
  } finally {
    t.cleanup();
  }
});

test("ask on a task with an open ask warns, and prints that task's earlier answers first (F-30)", async () => {
  const t = setup();
  try {
    assert.equal(await t.run("ask", "--task", "T2", "--question", "A different thing about backoff?"), 0);
    assert.deepEqual(t.out.slice(0, 2), [
      "T2 earlier answers:",
      "  A7 (11-30 09:10): Which database should the importer use for the staging copy of the customer table? → “Postgres, the staging one”",
    ]);
    assert.match(t.out[2], /^WARNING: T2 already has an open ask: A9 \(11-30 09:30\): Should the importer retry a failed row\?$/);
    assert.equal(t.out.at(-1), "asked A10 on T2");
    assert.equal(t.dash().asks.length, 3);
  } finally {
    t.cleanup();
  }
});

test("ask refuses the same question of the same task, and --again asks it knowingly", async () => {
  const t = setup();
  try {
    const before = t.text();
    assert.equal(await t.run("ask", "--task", "T2", "--question", "should the importer  retry a FAILED row?"), 2);
    assert.match(t.err.join("\n"), /refused: T2 already has this question as A9 \(open\)/);
    assert.equal(t.text(), before, "a refused ask writes nothing");
    assert.equal(await t.run("ask", "--task", "T2", "--question", "Should the importer retry a failed row?", "--again"), 0);
    assert.equal(t.dash().asks[0].id, "A10");
  } finally {
    t.cleanup();
  }
});

test("ask names a similar answered ask of another task and a similar standing rule", async () => {
  const t = setup();
  try {
    assert.equal(await t.run("ask", "--task", "T5", "--question", "Which database should the release notes importer use for the staging customer table?"), 0);
    assert.ok(t.out.some((l) => l.startsWith("similar answered ask A7 (T2, 11-30 09:10)")), t.out.join("\n"));
    const u = setup();
    try {
      assert.equal(await u.run("ask", "--task", "T5", "--question", "Should linked questions be one task, one at a time?"), 0);
      assert.ok(u.out.includes("similar standing rule: Linked questions are one task, one at a time."), u.out.join("\n"));
    } finally {
      u.cleanup();
    }
  } finally {
    t.cleanup();
  }
});

test("ask refuses an unknown task and a missing question; nothing is written", async () => {
  const t = setup();
  try {
    const before = t.text();
    assert.equal(await t.run("ask", "--task", "T99", "--question", "Anything?"), 2);
    assert.match(t.err.join("\n"), /the page has no task T99/);
    assert.equal(await t.run("ask", "--task", "T2"), 2);
    assert.match(t.err.join("\n"), /board ask needs --question/);
    assert.equal(t.text(), before);
  } finally {
    t.cleanup();
  }
});

test("answer closes the ask, adds the task's sub line, and refuses a second answer", async () => {
  const t = setup();
  try {
    assert.equal(await t.run("answer", "A9", "--answer", "Yes, twice"), 0);
    const a = t.dash().asks.find((x) => x.id === "A9");
    assert.equal(a.state, "answered");
    assert.equal(a.answer, "Yes, twice");
    assert.equal(a.answered, "11-30 12:00");
    assert.equal(t.dash().tasks.find((x) => x.id === "T2").sub[0], "A9 ANSWERED 11-30: “Yes, twice”");
    const before = t.text();
    assert.equal(await t.run("answer", "A9", "--answer", "No"), 2);
    assert.match(t.err.join("\n"), /A9 is already answered \(11-30 12:00\): Yes, twice/);
    assert.equal(await t.run("answer", "A99", "--answer", "x"), 2);
    assert.equal(t.text(), before);
  } finally {
    t.cleanup();
  }
});

test("task new takes the next T-id, refuses a duplicate title, notes a similar open task", async () => {
  const t = setup();
  try {
    assert.equal(await t.run("task", "new", "--title", "Build the importer for the customer staging table now", "--task-group", "CI", "--who", "w3"), 0);
    assert.ok(t.out.some((l) => l.startsWith("similar open task T2 (running)")), t.out.join("\n"));
    const d = t.dash();
    assert.deepEqual(d.tasks[0], { id: "T6", day: "11-30 12:00", origin: "added", group: "CI", title: "Build the importer for the customer staging table now", status: "open", who: "w3", evidence: "-", reports: [], sub: [] });
    assert.equal(await t.run("task", "new", "--title", "build the importer for the customer staging table NOW"), 2);
    assert.match(t.err.join("\n"), /already has this title as T6/);
    assert.equal(t.dash().tasks.length, 3);
  } finally {
    t.cleanup();
  }
});

test("task set changes named fields only, adds a sub line on top, and needs a field", async () => {
  const t = setup();
  try {
    assert.equal(await t.run("task", "set", "T2", "--status", "pending-report", "--blocked", "waiting for A9", "--sub", "plan written"), 0);
    let x = t.dash().tasks.find((y) => y.id === "T2");
    assert.equal(x.status, "pending-report");
    assert.equal(x.blocked, "waiting for A9");
    assert.deepEqual(x.sub, ["plan written", "A9 ASKED 11-30: Should the importer retry a failed row?"]);
    assert.equal(x.who, "w1");
    assert.equal(await t.run("task", "set", "T2", "--blocked", ""), 0);
    x = t.dash().tasks.find((y) => y.id === "T2");
    assert.ok(!("blocked" in x));
    assert.equal(await t.run("task", "set", "T2"), 2);
    assert.equal(await t.run("task", "set", "T99", "--status", "done"), 2);
  } finally {
    t.cleanup();
  }
});

test("report appends in order, refuses a path the task already lists, and says a missing file", async () => {
  const t = setup();
  try {
    const missing = path.join(t.dir, "not-yet.html").replace(/\\/g, "/");
    assert.equal(await t.run("report", "T2", "--label", "final", "--path", missing), 0);
    assert.ok(t.out.some((l) => l.includes("not on disk yet")));
    assert.deepEqual(t.dash().tasks.find((y) => y.id === "T2").reports.map((r) => r.label), ["plan", "final"]);
    assert.equal(await t.run("report", "T2", "--label", "again", "--path", "c:\\WORK\\plan.html"), 2);
    assert.match(t.err.join("\n"), /already lists C:\/work\/plan\.html as "plan"/);
    assert.equal(t.dash().tasks.find((y) => y.id === "T2").reports.length, 2);
  } finally {
    t.cleanup();
  }
});

test("a write keeps everything outside the changed blocks byte for byte, and leaves no temp file", async () => {
  const t = setup();
  try {
    const before = t.text();
    assert.equal(await t.run("ask", "--task", "T5", "--question", "Is the changelog final?"), 0);
    const after = t.text();
    const cutAt = (s, key) => s.slice(0, s.indexOf(`  ${key}: [`));
    assert.equal(cutAt(after, "asks"), cutAt(before, "asks"));
    const tail = (s) => s.slice(s.indexOf("  epicsAsOf"), s.indexOf("  tasks: ["));
    assert.equal(tail(after), tail(before));
    assert.ok(after.startsWith("// fixture:"));
    assert.deepEqual(fs.readdirSync(t.board), ["tasks.js"]);
  } finally {
    t.cleanup();
  }
});

test("a page that cannot be read, or none found, is an error and writes nothing", async () => {
  const t = setup();
  try {
    assert.equal(await main(["board", "ask", "--task", "T2", "--question", "x", "--board", path.join(t.dir, "nowhere")], t.deps), 1);
    assert.match(t.err.join("\n"), /cannot read .*tasks\.js/);
    assert.equal(await main(["board", "ask", "--task", "T2", "--question", "x"], t.deps), 2);
    assert.match(t.err.join("\n"), /no task page to write: no board file in the mod folder; pass --board <dir>/);
    assert.equal(await main(["board", "bogus"], t.deps), 2);
  } finally {
    t.cleanup();
  }
});
