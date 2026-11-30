import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { main } from "../skills/puppet-master/scripts/puppet.mjs";
import { makeDeps } from "./helpers.mjs";

// T75, built from the T81 design. The user's decisions: A175 "One file at the logs root, read by puppet logs",
// A177 "A helper command, run by the master on your words", A178 "At start only", A186 "Shown until done or snoozed".
const at = (d, h = 12) => () => new Date(2026, 9, d, h, 0, 0); // local time, October 2026 (today is the 28th)

function setup(now = at(28)) {
  const t = makeDeps({ now });
  t.logs = path.join(t.dir, "logs");
  t.file = path.join(t.logs, "reminders.json");
  t.read = () => JSON.parse(fs.readFileSync(t.file, "utf8"));
  t.run = async (args, { group } = {}) => {
    t.out.length = 0;
    t.err.length = 0;
    const code = await main([...(group ? ["--group", group] : []), ...args, "--logs", t.logs], t.deps);
    return code;
  };
  t.add = (extra = []) => t.run(["remind", "add", "--due", "2026-10-29", "--text", "recheck the disks", "--words", "remind me on the 29th", ...extra]);
  return t;
}

test("remind add writes R1 to reminders.json at the logs root: due, text, link, who, when, the user's words, state open, one history row (A175, A177)", async () => {
  const t = setup();
  try {
    assert.equal(await t.add(["--link", "/notes/disks.html", "--master", "m1"]), 0, t.err.join("\n"));
    assert.deepEqual(t.out, [`R1 due 2026-10-29: recheck the disks (${t.file})`]);
    const f = t.read();
    assert.equal(f.version, 1);
    assert.equal(f.reminders.length, 1);
    const r = f.reminders[0];
    const now = at(28)().toISOString();
    assert.deepEqual(r, {
      id: "R1", due: "2026-10-29", text: "recheck the disks", link: "/notes/disks.html",
      added: { at: now, by: "m1", words: "remind me on the 29th" },
      state: "open", until: null, history: [{ at: now, state: "open", due: "2026-10-29" }],
    });
    assert.ok(!fs.existsSync(`${t.file}.tmp`), "the write leaves no reminders.json.tmp behind");
  } finally {
    t.cleanup();
  }
});

test("remind add numbers R1, R2, R3 and never reuses an id after a done; link is null when not given", async () => {
  const t = setup();
  try {
    await t.add();
    await t.add();
    assert.equal(await t.run(["remind", "done", "R2"]), 0);
    await t.add();
    const ids = t.read().reminders.map((r) => r.id);
    assert.deepEqual(ids, ["R1", "R2", "R3"]);
    assert.equal(t.read().reminders[0].link, null);
    assert.equal(t.read().reminders[0].added.by, null, "no --master and no group: by is null");
  } finally {
    t.cleanup();
  }
});

test("remind add refuses a bad day, a day that does not exist, a day before today, an empty --text and a missing --words (exit 2)", async () => {
  const t = setup();
  try {
    for (const due of ["tomorrow", "2026-10-9", "2026-02-30"]) {
      assert.equal(await t.run(["remind", "add", "--due", due, "--text", "x", "--words", "w"]), 2, due);
      assert.match(t.err.join("\n"), new RegExp(`--due must be a day as YYYY-MM-DD, got "${due}"`));
    }
    assert.equal(await t.run(["remind", "add", "--text", "x", "--words", "w"]), 2);
    assert.match(t.err.join("\n"), /--due must be a day as YYYY-MM-DD/);
    assert.equal(await t.run(["remind", "add", "--due", "2026-10-01", "--text", "x", "--words", "w"]), 2);
    assert.match(t.err.join("\n"), /--due 2026-10-01 is before today \(2026-10-28\)/);
    assert.equal(await t.run(["remind", "add", "--due", "2026-10-29", "--text", "  ", "--words", "w"]), 2);
    assert.match(t.err.join("\n"), /remind add needs --text/);
    assert.equal(await t.run(["remind", "add", "--due", "2026-10-29", "--text", "x"]), 2);
    assert.match(t.err.join("\n"), /remind add needs --words: the user's words, verbatim/);
    assert.ok(!fs.existsSync(t.file), "a refused add writes nothing");
    assert.equal(await t.run(["remind", "add", "--due", "2026-10-28", "--text", "x", "--words", "w"]), 0, "due today is allowed");
  } finally {
    t.cleanup();
  }
});

test("remind add under --group writes <logs>/reminders.json, not <logs>/<group>/ (A175); by falls back to the group", async () => {
  const t = setup();
  try {
    assert.equal(await t.run(["remind", "add", "--due", "2026-10-29", "--text", "x", "--words", "w"], { group: "g1" }), 0, t.err.join("\n"));
    assert.ok(fs.existsSync(t.file));
    assert.ok(!fs.existsSync(path.join(t.logs, "g1", "reminders.json")));
    assert.equal(t.read().reminders[0].added.by, "g1");
    assert.deepEqual(t.out, [`R1 due 2026-10-29: x (${t.file})`]);
  } finally {
    t.cleanup();
  }
});

test("remind add redacts a token in --text and --words like a finding's note", async () => {
  const t = setup();
  try {
    const token = "ATATT0fakeTokenForTests0000000000000000000000";
    assert.equal(await t.run(["remind", "add", "--due", "2026-10-29", "--text", `use ${token}`, "--words", `say ${token}`]), 0);
    const r = t.read().reminders[0];
    assert.equal(r.text, "[redacted]");
    assert.equal(r.added.words, "[redacted]");
  } finally {
    t.cleanup();
  }
});

test("remind done sets done with a history row; refuses an unknown id (exit 1) and one already done (exit 1)", async () => {
  const t = setup();
  try {
    await t.add();
    t.deps.now = at(29);
    assert.equal(await t.run(["remind", "done", "R1"]), 0, t.err.join("\n"));
    assert.deepEqual(t.out, ["R1 done: recheck the disks"]);
    const r = t.read().reminders[0];
    assert.equal(r.state, "done");
    assert.equal(r.until, null);
    assert.deepEqual(r.history.map((h) => h.state), ["open", "done"]);
    assert.equal(await t.run(["remind", "done", "R9"]), 1);
    assert.match(t.err.join("\n"), new RegExp(`no reminder R9 in ${t.file.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}`));
    assert.equal(await t.run(["remind", "done", "R1"]), 1);
    assert.match(t.err.join("\n"), /R1 is already done \(2026-10-29\)/);
  } finally {
    t.cleanup();
  }
});

test("remind snooze moves the day and keeps the history; refuses a day not after today, an unknown id and a done reminder", async () => {
  const t = setup();
  try {
    await t.add();
    assert.equal(await t.run(["remind", "snooze", "R1", "--to", "2026-11-03"]), 0, t.err.join("\n"));
    assert.deepEqual(t.out, ["R1 snoozed to 2026-11-03: recheck the disks"]);
    assert.equal(await t.run(["remind", "snooze", "R1", "--to", "2026-11-10"]), 0, "a snoozed reminder may be snoozed again");
    const r = t.read().reminders[0];
    assert.equal(r.state, "snoozed");
    assert.equal(r.until, "2026-11-10");
    assert.equal(r.due, "2026-10-29", "the due day stays");
    assert.deepEqual(r.history.map((h) => [h.state, h.until]), [["open", undefined], ["snoozed", "2026-11-03"], ["snoozed", "2026-11-10"]]);
    assert.equal(await t.run(["remind", "snooze", "R1", "--to", "2026-10-28"]), 2);
    assert.match(t.err.join("\n"), /--to must be after today \(2026-10-28\)/);
    assert.equal(await t.run(["remind", "snooze", "R1"]), 2);
    assert.match(t.err.join("\n"), /--to must be a day as YYYY-MM-DD/);
    assert.equal(await t.run(["remind", "snooze", "R7", "--to", "2026-11-03"]), 1);
    assert.match(t.err.join("\n"), /no reminder R7/);
    await t.run(["remind", "done", "R1"]);
    assert.equal(await t.run(["remind", "snooze", "R1", "--to", "2026-11-20"]), 1);
    assert.match(t.err.join("\n"), /R1 is already done/);
  } finally {
    t.cleanup();
  }
});

test("remind with no sub-verb or an unknown one is a usage error (exit 2)", async () => {
  const t = setup();
  try {
    assert.equal(await t.run(["remind"]), 2);
    assert.match(t.err.join("\n"), /remind takes add, done or snooze, got ""/);
    assert.equal(await t.run(["remind", "delete", "R1"]), 2);
    assert.match(t.err.join("\n"), /remind takes add, done or snooze, got "delete"/);
    assert.equal(await t.run(["remind", "done"]), 2);
    assert.match(t.err.join("\n"), /remind done takes 2 argument\(s\)/);
  } finally {
    t.cleanup();
  }
});

test("logs prints one reminder line per reminder due today or earlier, after the report line, by day then id (A178)", async () => {
  const t = setup(at(28));
  try {
    fs.mkdirSync(path.join(t.logs, "2026-10-25"), { recursive: true });
    fs.writeFileSync(path.join(t.logs, "2026-10-25", "report.md"), "# 25\n");
    t.deps.now = at(25);
    await t.run(["remind", "add", "--due", "2026-10-28", "--text", "second by day", "--words", "w"]);
    await t.run(["remind", "add", "--due", "2026-10-26", "--text", "first by day", "--words", "w", "--link", "/a/b.html"]);
    await t.run(["remind", "add", "--due", "2026-10-30", "--text", "not yet", "--words", "w"]);
    t.deps.now = at(28);
    assert.equal(await t.run(["logs"]), 0, t.err.join("\n"));
    assert.deepEqual(t.out, [
      t.logs,
      `unreviewed report: ${path.join(t.logs, "2026-10-25", "report.md")}`,
      "reminder R2 due 2026-10-26: first by day (link: /a/b.html)",
      "reminder R1 due 2026-10-28: second by day",
    ]);
  } finally {
    t.cleanup();
  }
});

test("logs hides a done reminder and one snoozed past today, and shows the snoozed one again on its day (A186)", async () => {
  const t = setup(at(26));
  try {
    await t.run(["remind", "add", "--due", "2026-10-26", "--text", "a", "--words", "w"]);
    await t.run(["remind", "add", "--due", "2026-10-26", "--text", "b", "--words", "w"]);
    await t.run(["remind", "add", "--due", "2026-10-26", "--text", "c", "--words", "w"]);
    await t.run(["remind", "done", "R1"]);
    await t.run(["remind", "snooze", "R2", "--to", "2026-10-29"]);
    await t.run(["logs"]);
    assert.deepEqual(t.out, [t.logs, "reminder R3 due 2026-10-26: c"], "R1 done, R2 snoozed to the 29th");
    t.deps.now = at(29);
    await t.run(["logs"]);
    assert.deepEqual(t.out, [t.logs, "reminder R2 due 2026-10-26, snoozed to 2026-10-29: b", "reminder R3 due 2026-10-26: c"], "a due day in the past stays shown, an old one visibly old");
  } finally {
    t.cleanup();
  }
});

test("logs under --group prints the reminders from the logs root, after the grouped folder (A175)", async () => {
  const t = setup();
  try {
    await t.run(["remind", "add", "--due", "2026-10-28", "--text", "x", "--words", "w"]);
    assert.equal(await t.run(["logs"], { group: "g1" }), 0, t.err.join("\n"));
    assert.deepEqual(t.out, [path.join(t.logs, "g1"), "reminder R1 due 2026-10-28: x"]);
  } finally {
    t.cleanup();
  }
});

test("with no reminders file logs prints exactly what it printed before (the folder line)", async () => {
  const t = setup();
  try {
    assert.equal(await t.run(["logs"]), 0);
    assert.deepEqual(t.out, [t.logs]);
  } finally {
    t.cleanup();
  }
});

test("the work day starts at 05:00: a reminder due the 29th is not shown at 02:00 on the 29th, and is with PUPPET_DAY_START_HOUR=0", async () => {
  const t = setup(at(28));
  try {
    await t.add();
    t.deps.now = at(29, 2);
    await t.run(["logs"]);
    assert.deepEqual(t.out, [t.logs]);
    t.deps.env.PUPPET_DAY_START_HOUR = "0";
    await t.run(["logs"]);
    assert.deepEqual(t.out, [t.logs, "reminder R1 due 2026-10-29: recheck the disks"]);
  } finally {
    t.cleanup();
  }
});

test("a reminders.json that is not valid JSON, or has no reminders array, makes remind and logs fail naming the file (exit 1)", async () => {
  const t = setup();
  try {
    fs.mkdirSync(t.logs, { recursive: true });
    fs.writeFileSync(t.file, "{ not json");
    assert.equal(await t.add(), 1);
    assert.ok(t.err.join("\n").includes(`${t.file} is not valid JSON`));
    assert.equal(await t.run(["logs"]), 1);
    assert.deepEqual(t.out, [t.logs], "the folder line is printed first, then the failure");
    assert.ok(t.err.join("\n").includes(`${t.file} is not valid JSON`));
    fs.writeFileSync(t.file, JSON.stringify({ version: 1 }));
    assert.equal(await t.run(["logs"]), 1);
    assert.ok(t.err.join("\n").includes(`${t.file} has no reminders array`));
  } finally {
    t.cleanup();
  }
});

test("puppet list is not touched by reminders (A178: at start only)", async () => {
  const t = setup();
  try {
    await t.add();
    t.out.length = 0;
    assert.equal(await main(["list", "--json"], t.deps), 0);
    assert.ok(!t.out.join("\n").includes("reminder"));
  } finally {
    t.cleanup();
  }
});
