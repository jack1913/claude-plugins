// reminders.mjs — the master's reminders: one file, <logs root>/reminders.json, read by `puppet logs` at a master's
// start and changed by `puppet remind add|done|snooze`, which the master runs only on the user's words. The file sits
// at the logs root, never under a group, so whichever master starts next sees a reminder another one added.
// A reminder is never deleted: an id is never reused, and every change stays in its history.

import path from "node:path";

import { dayStartHour, redact, workDay } from "./harvest.mjs";
import { PuppetError } from "./puppet.mjs";

export const REMIND_VERBS = ["add", "done", "snooze"];

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

// The work day `date` falls in: the same day the logs folders use (it starts at 05:00, PUPPET_DAY_START_HOUR overrides).
const today = (deps) => workDay(deps.now(), dayStartHour(deps.env));

export const remindersPath = (logsRoot) => path.join(logsRoot, "reminders.json");

// A real day as YYYY-MM-DD: 2026-02-30 is refused.
function isDay(v) {
  if (typeof v !== "string" || !DAY_RE.test(v)) return false;
  const [y, m, d] = v.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

function checkDay(flag, v) {
  if (!isDay(v)) throw new PuppetError(`${flag} must be a day as YYYY-MM-DD, got "${v ?? ""}"`, 2);
}

// A missing file is an empty list; a file that is not valid JSON, or has no reminders array, fails loudly (as the roster file does).
function load(deps, p) {
  let text;
  try {
    text = deps.fs.readFileSync(p, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return { version: 1, reminders: [] };
    throw new PuppetError(`cannot read ${p}: ${e.message}`);
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new PuppetError(`${p} is not valid JSON: ${e.message}`);
  }
  if (!data || !Array.isArray(data.reminders)) throw new PuppetError(`${p} has no reminders array`);
  return data;
}

// The whole file to a temporary name, then a rename over the real one, so a crash never leaves half a file.
function save(deps, p, data) {
  deps.fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.tmp`;
  deps.fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  deps.fs.renameSync(tmp, p);
}

function find(data, p, id) {
  const r = data.reminders.find((x) => x.id === id);
  if (!r) throw new PuppetError(`no reminder ${id} in ${p}`);
  if (r.state === "done") {
    const last = r.history[r.history.length - 1];
    throw new PuppetError(`${id} is already done (${String(last?.at ?? "").slice(0, 10)})`);
  }
  return r;
}

export function addReminder(deps, { logsRoot, due, text, link, words, by }) {
  checkDay("--due", due);
  if (due < today(deps)) throw new PuppetError(`--due ${due} is before today (${today(deps)})`, 2);
  if (!String(text ?? "").trim()) throw new PuppetError("remind add needs --text", 2);
  if (!String(words ?? "").trim()) throw new PuppetError("remind add needs --words: the user's words, verbatim", 2);
  const p = remindersPath(logsRoot);
  const data = load(deps, p);
  const at = deps.now().toISOString();
  const r = {
    id: `R${data.reminders.length + 1}`,
    due,
    text: redact(text),
    link: link ?? null,
    added: { at, by: by ?? null, words: redact(words) },
    state: "open",
    until: null,
    history: [{ at, state: "open", due }],
  };
  data.reminders.push(r);
  save(deps, p, data);
  return { reminder: r, file: p };
}

export function doneReminder(deps, { logsRoot, id }) {
  const p = remindersPath(logsRoot);
  const data = load(deps, p);
  const r = find(data, p, id);
  r.state = "done";
  r.until = null;
  r.history.push({ at: deps.now().toISOString(), state: "done" });
  save(deps, p, data);
  return r;
}

export function snoozeReminder(deps, { logsRoot, id, to }) {
  checkDay("--to", to);
  if (to <= today(deps)) {
    throw new PuppetError(`--to must be after today (${today(deps)}): a reminder due today is already shown`, 2);
  }
  const p = remindersPath(logsRoot);
  const data = load(deps, p);
  const r = find(data, p, id);
  r.state = "snoozed";
  r.until = to;
  r.history.push({ at: deps.now().toISOString(), state: "snoozed", until: to });
  save(deps, p, data);
  return r;
}

// Due: open and due today or earlier, or snoozed and the snooze day today or earlier. A done one is never shown.
// By due day, then id (the number).
export function dueReminders(deps, { logsRoot }) {
  const day = today(deps);
  const num = (r) => Number(String(r.id).replace(/\D/g, ""));
  return load(deps, remindersPath(logsRoot))
    .reminders.filter((r) => (r.state === "open" && r.due <= day) || (r.state === "snoozed" && r.until <= day))
    .sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : num(a) - num(b)));
}

// The line `puppet logs` prints for one due reminder.
export function reminderLine(r) {
  const snoozed = r.state === "snoozed" ? `, snoozed to ${r.until}` : "";
  return `reminder ${r.id} due ${r.due}${snoozed}: ${r.text}${r.link ? ` (link: ${r.link})` : ""}`;
}
