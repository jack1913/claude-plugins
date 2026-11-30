import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  EVENT_KINDS,
  dayStartHour,
  extractEvents,
  harvest,
  redact,
  resolveLogsDir,
  workDay,
} from "../skills/puppet-master/scripts/harvest.mjs";
import { main } from "../skills/puppet-master/scripts/puppet.mjs";
import { agent, fixture, makeDeps } from "./helpers.mjs";

const SID = "abcdef12-0000-4000-8000-000000000000";
const NOON = () => new Date(2026, 9, 27, 12, 0, 0); // local time, so the day is 2026-10-27 anywhere
const DAY = "2026-10-27";
const readJsonl = (p) =>
  fs.readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

test("resolveLogsDir: PUPPET_LOGS_DIR and --logs override; else <PUPPET_ROOT>/puppet-master/logs; the root option; plugin data; config (T102 C3)", () => {
  const base = { flag: "/f", root: "/optroot", env: { PUPPET_LOGS_DIR: "/e", PUPPET_ROOT: "/envroot" }, pluginData: "/p", configDir: "/c" };
  assert.deepEqual(resolveLogsDir(base), { dir: "/e", source: "env" });
  assert.deepEqual(resolveLogsDir({ ...base, env: { PUPPET_ROOT: "/envroot" } }), { dir: "/f", source: "flag" });
  // no override: the root's own puppet-master/logs, the environment's root before the plugin option's
  assert.deepEqual(resolveLogsDir({ ...base, env: { PUPPET_ROOT: "/envroot" }, flag: undefined }), {
    dir: path.join("/envroot", "puppet-master", "logs"),
    source: "root-env",
  });
  assert.deepEqual(resolveLogsDir({ ...base, env: {}, flag: undefined }), {
    dir: path.join("/optroot", "puppet-master", "logs"),
    source: "root",
  });
  assert.deepEqual(resolveLogsDir({ ...base, env: {}, flag: undefined, root: undefined }), {
    dir: path.join("/p", "logs"),
    source: "plugin-data",
  });
  assert.deepEqual(resolveLogsDir({ env: {}, configDir: "/c" }), {
    dir: path.join("/c", "puppet-master", "logs"),
    source: "config",
  });
});

test("resolveLogsDir skips an empty or unsubstituted ${user_config...} root", () => {
  for (const root of ["", "  ", "${user_config.puppet_root}"]) {
    assert.equal(resolveLogsDir({ root, env: { PUPPET_ROOT: "" }, pluginData: "/p", configDir: "/c" }).source, "plugin-data");
  }
  const r = resolveLogsDir({
    root: "${user_config.puppet_root}",
    env: { PUPPET_LOGS_DIR: "" },
    pluginData: "${CLAUDE_PLUGIN_DATA}",
    configDir: "/c",
  });
  assert.equal(r.source, "config");
  assert.doesNotMatch(r.dir, /\$\{/);
});

test("redact blanks a whole text holding a JWT, an Atlassian token, a ghp_ token or KEY=value", () => {
  const secrets = [
    "token eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N",
    "here ATATT0fakeTokenForTests0000000000000000000000 end",
    "use ghp_abcdefghijklmnopqrstuvwxyz0123456789 now",
    "export SERVICE_API_TOKEN=s3cr3tvalue",
    "-----BEGIN OPENSSH PRIVATE KEY-----",
    "sk-proj-abcdefghijklmnopqrstuvwx",
  ];
  for (const s of secrets) assert.equal(redact(s), "[redacted]", s);
});

test("redact keeps ordinary text, short SHAs, UUIDs and Windows paths with spaces", () => {
  const plain = [
    "D:\\Work\\My Notes\\2026-10-27-review-draft.md",
    "merged as 1a2b3c4d on main",
    "session 1234abcd-0000-4000-8000-00000000beef is idle",
    "/d/work/plugins/puppet-master/skills/puppet-master/scripts/harvest",
  ];
  for (const s of plain) assert.equal(redact(s), s);
});

test("a token past the 300-character cut is still redacted", () => {
  const text = `${"x ".repeat(145)}ATATT0fakeTokenForTests0000000000000000000000`;
  const transcript = `${JSON.stringify({ type: "user", timestamp: "2026-10-27T12:00:00Z", message: { role: "user", content: text } })}\n`;
  const { events } = extractEvents(transcript, { sessionId: SID, session: "u1", fromLine: 0 });
  assert.equal(events[0].excerpt, "[redacted]");
});

test("extractEvents finds each kind once in the fixture and ignores the sidechain and every near-miss", () => {
  const { events, nextLine } = extractEvents(fixture("transcript-harvest.jsonl"), {
    sessionId: SID,
    session: "u1",
    fromLine: 0,
  });
  assert.deepEqual(events.map((e) => e.kind).sort(), [...EVENT_KINDS].sort());
  assert.equal(nextLine, 25);
  const byKind = Object.fromEntries(events.map((e) => [e.kind, e]));
  assert.equal(byKind["user-turn"].excerpt, "wait");
  assert.equal(byKind["user-turn"].id, "abcdef12:1");
  assert.equal(byKind["message-out"].excerpt, "fe-collector: The user answered: proceed.");
  assert.match(byKind["message-in"].excerpt, /STOP at step 1/);
  assert.match(byKind["command-failed"].excerpt, /^git push origin main → Exit code 128/);
  assert.match(byKind["manual-cli"].excerpt, /claude stop eb46e69e/);
  assert.match(byKind["cli-unknown"].excerpt, /claude ps/);
  assert.equal(byKind["compact-manual"].excerpt, "manual 477503→28842");
  assert.equal(byKind["compact-auto"].excerpt, "auto 218034→?");
  assert.equal(byKind["classifier-denied"].excerpt, "[Unrequested Commit in a Connected App] gh pr ready 192 --repo acme/backend");
  for (const e of events) {
    assert.equal(e.sessionId, SID);
    assert.equal(e.session, "u1");
    assert.ok(e.ts);
  }
});

// brainiac P-20261112-8, item 4: the analyst saw no classifier refusal (the proof pass found 27 in
// puppet sessions, harvest recorded none). The texts are real ones, from 2026-11-10.
test("a classifier refusal is recorded with its category, or none, and the call it refused, redacted and cut", () => {
  const l = (o) => `${JSON.stringify({ timestamp: "2026-10-27T12:00:00Z", ...o })}\n`;
  const call = (id, name, input) => l({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] } });
  const refused = (id, text) => l({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, is_error: true, content: text }] } });
  const NONE = "Permission for this action was denied by the Claude Code auto mode classifier. Reason: The server-side auto mode classifier judged this action dangerous (it gave no explanation). If you have other tasks";
  const CAT = "Permission for this action was denied by the Claude Code auto mode classifier. Reason: [External System Writes]. If you have other tasks";
  const text =
    call("a", "Bash", { command: "brainiac.cmd jira transition --epic EPIC-1 --to in-progress" }) +
    refused("a", NONE) +
    call("b", "mcp__jira__create_issue", { project: "X", summary: "a bug" }) +
    refused("b", CAT) +
    call("c", "Bash", { command: `curl -H "x: ATATT0fakeTokenForTests0000000000000000000000" ${"x".repeat(400)}` }) +
    refused("c", CAT);
  const { events } = extractEvents(text, { sessionId: SID, session: "u1", fromLine: 0 });
  assert.deepEqual(events.map((e) => e.kind), ["classifier-denied", "classifier-denied", "classifier-denied"]);
  assert.equal(events[0].excerpt, "[no category] brainiac.cmd jira transition --epic EPIC-1 --to in-progress");
  assert.equal(events[1].excerpt, '[External System Writes] mcp__jira__create_issue {"project":"X","summary":"a bug"}');
  assert.equal(events[2].excerpt, "[redacted]");
  const long = extractEvents(call("d", "Bash", { command: "y ".repeat(400) }) + refused("d", CAT), { sessionId: SID, session: "u1", fromLine: 0 });
  assert.equal(long.events[0].excerpt.length, 300);
  // A near-miss: a result that only quotes the sentence (a `cat` of the proof) is no event.
  const quoted = extractEvents(call("e", "Bash", { command: "cat proof.md" }) + refused("e", `Notes: ${CAT}`), { sessionId: SID, session: "u1", fromLine: 0 });
  assert.deepEqual(quoted.events, []);
});

test("extractEvents stops before a partial last line and reads it on the next run", () => {
  const lines = fixture("transcript-harvest.jsonl").split(/\r?\n/).filter(Boolean);
  const crlf = `${lines.slice(0, 3).join("\r\n")}\r\n${lines[3].slice(0, 40)}`;
  const first = extractEvents(crlf, { sessionId: SID, session: "u1", fromLine: 0 });
  assert.equal(first.nextLine, 3);
  assert.deepEqual(first.events.map((e) => e.kind), ["user-turn"]);
  const whole = `${lines.slice(0, 4).join("\r\n")}\r\n`;
  const second = extractEvents(whole, { sessionId: SID, session: "u1", fromLine: first.nextLine });
  assert.equal(second.nextLine, 4);
  assert.deepEqual(second.events.map((e) => e.kind), ["message-in"]);
  assert.equal(second.events[0].id, "abcdef12:4");
});

test("extractEvents refuses a bad line that is not the last", () => {
  const lines = fixture("transcript-harvest.jsonl").split(/\r?\n/).filter(Boolean);
  const bad = [lines[0], "{oops", lines[1]].join("\n");
  assert.throws(() => extractEvents(bad, { sessionId: SID, session: "u1", fromLine: 0 }), /u1 transcript line 2 is not valid JSON/);
});

function harvestSetup() {
  const t = makeDeps({ now: NOON });
  t.writeTranscript(SID, fixture("transcript-harvest.jsonl"));
  t.logs = path.join(t.dir, "logs");
  return t;
}

test("harvest appends events, advances offsets and adds to the day's stats", () => {
  const t = harvestSetup();
  try {
    const r = harvest(t.deps, { logsDir: t.logs, sessions: [{ name: "u1", sessionId: SID }] });
    assert.deepEqual(r, { sessions: 1, missing: [], restarted: [], lines: 25, events: 11, day: DAY, days: [DAY] });
    assert.equal(readJsonl(path.join(t.logs, DAY, "events.jsonl")).length, 11);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(t.logs, "offsets.json"), "utf8")), { [SID]: 25 });
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(t.logs, DAY, "harvest-stats.json"), "utf8")), {
      runs: 1,
      sessions: ["u1"],
      lines: 25,
      events: 11,
    });
  } finally {
    t.cleanup();
  }
});

test("harvest run twice reads nothing new the second time", () => {
  const t = harvestSetup();
  try {
    harvest(t.deps, { logsDir: t.logs, sessions: [{ name: "u1", sessionId: SID }] });
    const r = harvest(t.deps, { logsDir: t.logs, sessions: [{ name: "u1", sessionId: SID }] });
    assert.equal(r.events, 0);
    assert.equal(r.lines, 0);
    const stats = JSON.parse(fs.readFileSync(path.join(t.logs, DAY, "harvest-stats.json"), "utf8"));
    assert.equal(stats.runs, 2);
    assert.equal(stats.events, 11);
  } finally {
    t.cleanup();
  }
});

test("harvest reports roster sessions without a transcript as missing", () => {
  const t = harvestSetup();
  try {
    const r = harvest(t.deps, {
      logsDir: t.logs,
      sessions: [
        { name: "u1", sessionId: SID },
        { name: "u2", sessionId: "99999999-0000-4000-8000-000000000000" },
      ],
    });
    assert.deepEqual(r.missing, ["u2"]);
    assert.equal(r.sessions, 1);
  } finally {
    t.cleanup();
  }
});

test("cli: harvest prints the one-line log", async () => {
  const u1 = agent("u1", 1, { kind: "interactive", id: undefined, state: undefined, status: "idle" });
  const me = agent("master", 2, { kind: "interactive", id: undefined, state: undefined, status: "busy" });
  const t = makeDeps({ agents: [u1, me], now: NOON });
  try {
    t.writeTranscript(me.sessionId, fixture("transcript-harvest.jsonl"));
    t.writeRegistry({
      workers: { u1: { sessionId: u1.sessionId, cwd: u1.cwd, checkout: u1.cwd, kind: "interactive", role: "worker", job: null, jobState: "clean" } },
    });
    const logs = path.join(t.dir, "my logs");
    assert.equal(await main(["harvest", "--logs", logs, "--plugin-data", "${CLAUDE_PLUGIN_DATA}", "--master", "master"], t.deps), 0);
    assert.deepEqual(t.out, [`harvested 11 events from 1 sessions (25 new lines) into ${logs}; no transcript: u1`]);
  } finally {
    t.cleanup();
  }
});

// Sessions leave the roster (closed, gone, re-adopted after a clear) while their unread
// transcript lines still matter: the next harvest reads them once.
function rosterHarvestSetup(agents, workers) {
  const t = makeDeps({ agents, now: NOON });
  t.writeRegistry({ workers });
  t.logs = path.join(t.dir, "logs");
  t.harvest = async () => {
    t.out.length = 0;
    assert.equal(await main(["harvest", "--logs", t.logs], t.deps), 0);
    return t.out[0];
  };
  return t;
}

test("harvest still reads a worker closed since the last harvest, once", async () => {
  const w1 = agent("w1", 1);
  const t = rosterHarvestSetup([w1], {
    w1: { id: w1.id, sessionId: w1.sessionId, cwd: w1.cwd, checkout: w1.cwd, kind: "background", role: "worker", job: "x", jobState: "done" },
  });
  try {
    t.writeTranscript(w1.sessionId, fixture("transcript-harvest.jsonl"));
    assert.equal(await main(["close", "w1"], t.deps), 0);
    t.deps.agents = [];
    assert.match(await t.harvest(), /^harvested 11 events from 1 sessions/);
    assert.match(await t.harvest(), /^harvested 0 events from 0 sessions/);
    assert.deepEqual(t.readRegistry().pendingHarvest ?? [], []);
  } finally {
    t.cleanup();
  }
});

test("harvest reads a session that list dropped as gone", async () => {
  const u1 = agent("u1", 1, { kind: "interactive", id: undefined, state: undefined, status: "idle" });
  const t = rosterHarvestSetup([], {
    u1: { sessionId: u1.sessionId, cwd: u1.cwd, checkout: u1.cwd, kind: "interactive", role: "worker", job: "x", jobState: "active" },
  });
  try {
    t.writeTranscript(u1.sessionId, fixture("transcript-harvest.jsonl"));
    assert.equal(await main(["list"], t.deps), 0);
    assert.equal(t.readRegistry().workers.u1, undefined);
    assert.match(await t.harvest(), /^harvested 11 events from 1 sessions/);
  } finally {
    t.cleanup();
  }
});

test("re-adopting a cleared window still harvests its old transcript", async () => {
  const u1 = agent("u1", 1, { kind: "interactive", id: undefined, state: undefined, status: "idle" });
  const oldSid = "0ld5e551-0000-4000-8000-000000000000";
  const t = rosterHarvestSetup([u1], {
    u1: { sessionId: oldSid, cwd: u1.cwd, checkout: u1.cwd, kind: "interactive", role: "worker", job: "x", jobState: "done" },
  });
  t.deps.run = ((run) => (cmd, args, opts) => (cmd === "git" ? { code: 0, stdout: `${u1.cwd}\n`, stderr: "" } : run(cmd, args, opts)))(t.deps.run);
  try {
    t.writeTranscript(oldSid, fixture("transcript-harvest.jsonl"));
    assert.equal(await main(["adopt", "u1"], t.deps), 0);
    assert.equal(t.readRegistry().workers.u1.sessionId, u1.sessionId);
    assert.match(await t.harvest(), /^harvested 11 events from 1 sessions .*; no transcript: u1$/);
  } finally {
    t.cleanup();
  }
});

test("redact keeps a token count, a long snake_case id and a hyphenated plan name", () => {
  const plain = [
    "compacted: tokens: 218034 before",
    "FAILED tests/test_onboard_repo.py::test_find_predecessors_survives_broken_entries",
    "MAX_CONTEXT_TOKENS_FOR_THE_DEFAULT_WINDOW_SETTING is documented",
  ];
  for (const s of plain) assert.equal(redact(s), s);
});

test("redact still blanks a lower-case password, a full SHA and a mixed-case base64 run", () => {
  const secrets = [
    "password: hunter2go",
    "commit 3f9c2a7b1e4d5c6a8b9f0e1d2c3b4a5f6e7d8c9b",
    "key Zm9vYmFyQmF6UXV4MTIzNDU2Nzg5MGFiY2RlZmdoaWo=",
  ];
  for (const s of secrets) assert.equal(redact(s), "[redacted]", s);
});

test("harvest restarts a transcript that shrank below its offset, and says so", () => {
  const t = harvestSetup();
  try {
    harvest(t.deps, { logsDir: t.logs, sessions: [{ name: "u1", sessionId: SID }] });
    const lines = fixture("transcript-harvest.jsonl").split(/\r?\n/).filter(Boolean);
    t.writeTranscript(SID, `${lines.slice(0, 4).join("\n")}\n`);
    const r = harvest(t.deps, { logsDir: t.logs, sessions: [{ name: "u1", sessionId: SID }] });
    assert.deepEqual(r.restarted, ["u1"]);
    assert.equal(r.lines, 4);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(t.logs, "offsets.json"), "utf8")), { [SID]: 4 });
  } finally {
    t.cleanup();
  }
});

test("harvest refuses while another harvest holds the lock, and takes over a stale one", () => {
  const t = harvestSetup();
  const lock = path.join(t.logs, "harvest.lock");
  const sessions = [{ name: "u1", sessionId: SID }];
  try {
    fs.mkdirSync(t.logs, { recursive: true });
    fs.writeFileSync(lock, "other");
    assert.throws(() => harvest(t.deps, { logsDir: t.logs, sessions }), /another harvest is running/);
    assert.equal(fs.existsSync(path.join(t.logs, DAY, "events.jsonl")), false);
    const old = new Date(Date.now() - 10 * 60 * 1000);
    fs.utimesSync(lock, old, old);
    assert.equal(harvest(t.deps, { logsDir: t.logs, sessions }).events, 11);
    assert.equal(fs.existsSync(lock), false);
  } finally {
    t.cleanup();
  }
});

test("a failed harvest leaves no lock behind", () => {
  const t = harvestSetup();
  try {
    t.writeTranscript(SID, "{oops\n{}\n");
    assert.throws(() => harvest(t.deps, { logsDir: t.logs, sessions: [{ name: "u1", sessionId: SID }] }), /not valid JSON/);
    assert.equal(fs.existsSync(path.join(t.logs, "harvest.lock")), false);
  } finally {
    t.cleanup();
  }
});

test("cli: harvest names a transcript it restarted from the top", async () => {
  const u1 = agent("u1", 1, { kind: "interactive", id: undefined, state: undefined, status: "idle" });
  const t = rosterHarvestSetup([u1], {
    u1: { sessionId: u1.sessionId, cwd: u1.cwd, checkout: u1.cwd, kind: "interactive", role: "worker", job: null, jobState: "clean" },
  });
  try {
    t.writeTranscript(u1.sessionId, fixture("transcript-harvest.jsonl"));
    await t.harvest();
    t.writeTranscript(u1.sessionId, `${fixture("transcript-harvest.jsonl").split(/\r?\n/)[0]}\n`);
    assert.match(await t.harvest(), /; restarted from the top \(transcript shrank\): u1$/);
  } finally {
    t.cleanup();
  }
});

test("a notify_when_idle subscription with no message is not harvested as a message", () => {
  const send = (input) =>
    `${JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "t", name: "SendMessage", input }] } })}\n`;
  const text = send({ to: "w1", notify_when_idle: true }) + send({ to: "w1", message: "hello" });
  const { events } = extractEvents(text, { sessionId: "abcdef12-0", session: "m", fromLine: 0 });
  assert.deepEqual(events.map((e) => e.excerpt), ["w1: hello"]);
});

test("workDay: the day starts at 05:00 local, PUPPET_DAY_START_HOUR moves it, a bad value is refused", () => {
  assert.equal(workDay(new Date(2026, 9, 28, 4, 59)), "2026-10-27");
  assert.equal(workDay(new Date(2026, 9, 28, 5, 0)), "2026-10-28");
  assert.equal(workDay(new Date(2026, 9, 28, 0, 30), dayStartHour({ PUPPET_DAY_START_HOUR: "0" })), "2026-10-28");
  assert.equal(dayStartHour({}), 5);
  for (const v of ["24", "-1", "5.5", "five"]) {
    assert.throws(() => dayStartHour({ PUPPET_DAY_START_HOUR: v }), /PUPPET_DAY_START_HOUR must be a whole hour from 0 to 23/);
  }
});

test("harvest files each event under the work day of its own timestamp", () => {
  const local = (d, h, m = 0) => new Date(2026, 9, d, h, m).toISOString();
  const userLine = (ts, text) => `${JSON.stringify({ type: "user", timestamp: ts, message: { role: "user", content: text } })}\n`;
  const t = makeDeps({ now: () => new Date(2026, 9, 28, 10, 0) });
  t.logs = path.join(t.dir, "logs");
  t.writeTranscript(
    SID,
    userLine(local(27, 23, 30), "late") + userLine(local(28, 2, 0), "after midnight") + userLine(local(28, 9, 0), "morning"),
  );
  try {
    const r = harvest(t.deps, { logsDir: t.logs, sessions: [{ name: "u1", sessionId: SID }] });
    assert.deepEqual([r.day, r.days, r.events], ["2026-10-28", ["2026-10-27", "2026-10-28"], 3]);
    const excerpts = (d) => readJsonl(path.join(t.logs, d, "events.jsonl")).map((e) => e.excerpt);
    assert.deepEqual(excerpts("2026-10-27"), ["late", "after midnight"]);
    assert.deepEqual(excerpts("2026-10-28"), ["morning"]);
    const stats = (d) => JSON.parse(fs.readFileSync(path.join(t.logs, d, "harvest-stats.json"), "utf8"));
    assert.deepEqual(stats("2026-10-27"), { runs: 0, sessions: ["u1"], lines: 0, events: 2 });
    assert.deepEqual(stats("2026-10-28"), { runs: 1, sessions: ["u1"], lines: 3, events: 1 });
  } finally {
    t.cleanup();
  }
});

test("an AskUserQuestion answer is a user turn, also when the question was read on an earlier run; a declined dialog is not", () => {
  const l = (o) => `${JSON.stringify({ timestamp: "2026-10-27T12:00:00Z", ...o })}\n`;
  const ask = (id) => l({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "AskUserQuestion", input: { questions: [] } }] } });
  const result = (id, content, isError) =>
    l({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content, ...(isError ? { is_error: true } : {}) }] } });
  const text =
    ask("q1") +
    result("q1", 'The user answered: "Use idle sessions?"="Yes, use them"') +
    ask("q2") +
    result("q2", "The user doesn't want to proceed with this tool use.", true);
  const all = extractEvents(text, { sessionId: SID, session: "m", fromLine: 0 }).events;
  assert.deepEqual(all.map((e) => [e.kind, e.excerpt]), [["user-turn", 'The user answered: "Use idle sessions?"="Yes, use them"']]);
  const later = extractEvents(text, { sessionId: SID, session: "m", fromLine: 1 }).events;
  assert.deepEqual(later.map((e) => e.id), ["abcdef12:2"]);
});
