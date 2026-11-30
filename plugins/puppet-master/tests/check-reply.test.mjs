// T102 C4 (T90 Job 3, A214 (b)): check-reply.mjs compares the master's reply with the task page, and the
// mod's turn.complete hook runs it: one dim line, the findings attached as hidden context to the next prompt.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { checkReply } from "../skills/puppet-master/templates/task-page/check-reply.mjs";
import { register } from "../hooks/puppet-mod.js";

const PLUGIN_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(PLUGIN_DIR, "skills", "puppet-master", "templates", "task-page", "check-reply.mjs");

const TASKS = `window.DASH = {
  asks: [
    { id: "A1", task: "T1", state: "open", question: "Push?" },
    { id: "A2", task: "T1", state: "answered", answer: "yes" },
  ],
  tasks: [
    { id: "T1", status: "waiting-you", title: "one" },
    { id: "T2", status: "running", title: "two" },
    { id: "T3", status: "done", title: "three" },
    { id: "T4", status: "pending-report", title: "four" },
  ],
};
`;
const there = (p) => p === "/x/there.html" || p === "C:/x/there.html";
const run = (reply) => checkReply({ reply, tasksText: TASKS, exists: there });
const kinds = (r) => r.map((f) => f.kind);

test("a clean reply has no findings", () => {
  assert.deepEqual(run("T2 is running. The report is at /x/there.html. A1 waits for you."), []);
});

test("a report path that is not on disk is a finding; one that is, is not", () => {
  const r = run("The report will be at /x/later.html and C:\\x\\there.html.");
  assert.deepEqual(kinds(r), ["report-missing"]);
  assert.match(r[0].text, /\/x\/later\.html/);
});

test("'nothing waits' while an ask is open is a finding", () => {
  const r = run("Nothing waits for you right now.");
  assert.deepEqual(kinds(r), ["nothing-waits"]);
  assert.match(r[0].text, /1 open ask: A1/);
  assert.deepEqual(run("Nothing waits for you."), run("nothing waits"));
});

test("an A-id the page does not have is a finding", () => {
  const r = run("A1 and A999 wait.");
  assert.deepEqual(kinds(r), ["unknown-ask"]);
  assert.match(r[0].text, /A999/);
});

test("a T-id called done while the page says running (or the other way round) is a finding", () => {
  const r = run("T2 is done. T3 is still running. T4 finished. T1 is running.");
  assert.deepEqual(kinds(r), ["task-state", "task-state", "task-state"]);
  assert.match(r[0].text, /T2.*done.*page says running/);
  assert.match(r[1].text, /T3.*running.*page says done/);
  assert.match(r[2].text, /T1.*running.*page says waiting-you/);
});

// ---- false positives seen on the live page (11-30): only an explicit, present-tense status claim counts ----
const LIVE = `window.DASH = {
  asks: [],
  tasks: [
    { id: "T107", status: "running", title: "scan" },
    { id: "T108", status: "running", title: "new", reports: [{ label: "report", path: "/x/t108-report.html" }] },
    { id: "T109", status: "done", title: "old", reports: [{ label: "report", path: "/x/t109-report.html" }] },
    { id: "T110", status: "done", title: "delivered" },
  ],
};
`;
const live = (reply) => checkReply({ reply, tasksText: LIVE, exists: there });

test("a report that 'will be' at a path is a future statement, not a status claim about the task", () => {
  assert.deepEqual(live("T107 keeps going; its report will be at /x/there.html, and the page shows T107 running."), []);
  assert.deepEqual(live("Once T107 is done I will tell you."), []);
  assert.deepEqual(live("T107 will be done tonight."), []);
});

test("'finished searching' in a sentence about a running job is no claim that the task finished", () => {
  assert.deepEqual(live("T107 is running: the worker finished searching the repository and starts the scan."), []);
  assert.deepEqual(live("T107 finished searching, still working."), []);
  assert.deepEqual(kinds(live("T107 is finished.")), ["task-state"]);
});

test("a past-tense sentence that also states the current state does not count", () => {
  assert.deepEqual(live("T107 was still running then; it has now delivered its report, and the page shows it as done."), []);
  assert.deepEqual(live("T110 was running earlier."), []);
});

test("only the reply's latest status claim per task counts", () => {
  assert.deepEqual(live("T107 is done. Correction: T107 is running."), []);
  assert.deepEqual(kinds(live("T107 is running. Correction: T107 is done.")), ["task-state"]);
});

test("a report path the page lists for a running task is the expected future report; it is flagged only when called written or ready", () => {
  assert.deepEqual(live("T108 is running; its report goes to /x/t108-report.html."), []);
  assert.deepEqual(live("T108 is running, the page lists /x/t108-report.html."), []);
  const r = live("The report is written at /x/t108-report.html.");
  assert.deepEqual(kinds(r), ["report-missing"]);
  assert.deepEqual(kinds(live("The report is ready: /x/t108-report.html")), ["report-missing"]);
  assert.deepEqual(live("The report will be written at /x/t108-report.html."), []);
});

test("a path the page lists for a done task, or one the page does not list, is flagged as before", () => {
  assert.deepEqual(kinds(live("See /x/t109-report.html.")), ["report-missing"]);
  assert.deepEqual(kinds(live("See /x/not-on-the-page.html.")), ["report-missing"]);
});

test("with no page data the check says nothing about asks and tasks, only about files", () => {
  assert.deepEqual(checkReply({ reply: "Nothing waits. T9 is done. A5.", tasksText: "", exists: there }), []);
});

test("the CLI reads the tasks file and the reply file and prints the findings as JSON", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "check-reply-test-"));
  try {
    fs.writeFileSync(path.join(dir, "tasks.js"), TASKS);
    fs.writeFileSync(path.join(dir, "reply.txt"), "Nothing waits. Report: /x/nowhere-at-all.html");
    const out = JSON.parse(execFileSync("node", [SCRIPT, "--tasks", path.join(dir, "tasks.js"), "--reply", path.join(dir, "reply.txt")], { encoding: "utf8" }));
    assert.deepEqual(out.findings.map((f) => f.kind).sort(), ["nothing-waits", "report-missing"]);
    const bad = spawnSync("node", [SCRIPT, "--tasks", path.join(dir, "missing.js"), "--reply", path.join(dir, "reply.txt")], { encoding: "utf8" });
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /cannot read/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- the mod's side, against a fake `$` ----
const DIR = "/mod";
const SID = "11111111-aaaa";

function modSetup({ board = true, exit = 0, stdout } = {}) {
  const fsMap = new Map();
  if (board) fsMap.set(`${DIR}/board/${SID}.json`, JSON.stringify({ dir: "/board", port: 8747 }));
  const calls = { log: [], run: [] };
  const handlers = {};
  const $ = {
    env: { get: async (n) => (n === "PUPPET_MOD_DIR" ? DIR : undefined) },
    fs: {
      exists: async (p) => fsMap.has(p),
      read: async (p) => {
        if (!fsMap.has(p)) throw new Error(`ENOENT ${p}`);
        return fsMap.get(p);
      },
      write: async (p, t) => void fsMap.set(p, t),
    },
    clock: { now: async () => 1_000_000, every() {}, after() {}, sleep: () => new Promise(() => {}) },
    config: { list: async () => [{ key: "puppet-master.self_compact", value: "on" }] },
    session: { id: async () => SID },
    plugin: { root: "/plugin" },
    ui: { log: (t) => calls.log.push(t), status() {} },
    process: {
      run: async (argv, init) => {
        calls.run.push({ argv, init });
        return { exitCode: exit, stdout: stdout ?? "", stderr: exit ? "boom" : "" };
      },
    },
  };
  register((name, fn) => void (handlers[name] = fn));
  return { $, fsMap, calls, handlers };
}
const pass = async (e) => e;
const finding = { kind: "report-missing", text: "named report path not on disk: /x/later.html" };

test("mod: turn.complete runs the check on the master's reply, logs one dim line and attaches the findings to the next prompt", async () => {
  const t = modSetup({ stdout: JSON.stringify({ findings: [finding, { kind: "nothing-waits", text: "the reply says nothing waits; the page has 1 open ask: A1" }] }) });
  await t.handlers["turn.complete"](t.$, { answer: "Nothing waits. /x/later.html", reason: "answer", turnId: "t1", durationMs: 5, isAborted: false }, pass);
  assert.equal(t.calls.run.length, 1);
  const argv = t.calls.run[0].argv;
  assert.ok(argv.includes("/plugin/skills/puppet-master/templates/task-page/check-reply.mjs"), argv.join(" "));
  assert.equal(argv[argv.indexOf("--tasks") + 1], "/board/tasks.js");
  assert.equal(t.fsMap.get(argv[argv.indexOf("--reply") + 1]), "Nothing waits. /x/later.html", "the reply goes to a file the check reads");
  assert.equal(t.calls.log.length, 1);
  assert.match(t.calls.log[0], /^puppet-master reply check: 2 findings: /);
  assert.ok(!t.calls.log[0].includes("\n"), "one line");
  // the next prompt carries the findings as hidden context, once
  const e1 = await t.handlers["prompt.submit"](t.$, { text: "ok", wait: false, origin: { kind: "user" } }, pass);
  assert.equal(e1.text, "ok");
  assert.equal(e1.context.length, 1);
  assert.match(e1.context[0], /named report path not on disk: \/x\/later\.html/);
  assert.match(e1.context[0], /reply says nothing waits/);
  const e2 = await t.handlers["prompt.submit"](t.$, { text: "again", wait: false, origin: { kind: "user" } }, pass);
  assert.equal(e2.context, undefined, "attached once");
});

test("mod: no findings, no board file, a subagent's end or an aborted turn: no line and no context", async () => {
  const quiet = modSetup({ stdout: JSON.stringify({ findings: [] }) });
  await quiet.handlers["turn.complete"](quiet.$, { answer: "fine", reason: "answer", turnId: "t", durationMs: 1, isAborted: false }, pass);
  assert.equal(quiet.calls.log.length, 0);
  assert.equal((await quiet.handlers["prompt.submit"](quiet.$, { text: "x", wait: false, origin: { kind: "user" } }, pass)).context, undefined);
  for (const [opts, e] of [
    [{ board: false }, { answer: "x", reason: "answer" }],
    [{ stdout: JSON.stringify({ findings: [finding] }) }, { answer: "x", reason: "answer", agentId: "sub1" }],
    [{ stdout: JSON.stringify({ findings: [finding] }) }, { answer: "x", reason: "aborted" }],
    [{ stdout: JSON.stringify({ findings: [finding] }) }, { answer: "", reason: "answer" }],
  ]) {
    const t = modSetup(opts);
    await t.handlers["turn.complete"](t.$, { turnId: "t", durationMs: 1, isAborted: false, ...e }, pass);
    assert.equal(t.calls.run.length, 0, JSON.stringify(e));
    assert.equal(t.calls.log.length, 0);
  }
});

test("mod: a failing check is logged once as an error and never stops the turn's end", async () => {
  const t = modSetup({ exit: 2 });
  const r = await t.handlers["turn.complete"](t.$, { answer: "x", reason: "answer", turnId: "t", durationMs: 1, isAborted: false }, async (e) => ({ text: e.answer }));
  assert.deepEqual(r, { text: "x" });
  assert.equal(t.calls.log.length, 1);
  assert.match(t.calls.log[0], /^puppet-master mod: reply check exited 2/);
});
