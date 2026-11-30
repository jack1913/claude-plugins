// board.mjs — the data verbs of the task page: `puppet board ask|answer|task|report` write the page's
// tasks.js (window.DASH) in place of hand edits and throwaway scripts (P-20261117-2, P-20261123-10).
// Node built-ins only. The file is a script, so it is read in a sandbox and only the array blocks a verb
// changes (`asks`, `tasks`) are rewritten, one JSON record per line; everything else in the file stays as it is.
// A verb checks before it writes (a duplicate, an open ask of the same task, earlier answers) and says what it
// found; it takes the next id from the page itself, so a guessed id cannot clash (F-29).

import path from "node:path";
import vm from "node:vm";

export class BoardError extends Error {
  constructor(message, exitCode = 1) {
    super(message);
    this.name = "BoardError";
    this.exitCode = exitCode;
  }
}

const usage = (m) => new BoardError(m, 2);

// --- reading and writing tasks.js ------------------------------------------------------

export function loadBoard(deps, dir) {
  const file = path.join(dir, "tasks.js");
  let text;
  try {
    text = deps.fs.readFileSync(file, "utf8");
  } catch (e) {
    throw new BoardError(`cannot read ${file}: ${e.message}`);
  }
  return { file, text, dash: parseDash(text, file) };
}

function parseDash(text, file) {
  try {
    const sandbox = { window: {} };
    vm.runInNewContext(text, sandbox, { timeout: 1000 });
    const dash = sandbox.window.DASH;
    if (!dash || typeof dash !== "object") throw new Error("no window.DASH in it");
    return dash;
  } catch (e) {
    throw new BoardError(`cannot read ${file}: ${e.message}`);
  }
}

// The text range of the `[...]` of a top-level `<key>: [` line (bracket depth, strings aware).
function arrayRange(text, key, file) {
  const re = new RegExp(`^[ \\t]*"?${key}"?: *\\[`, "gm");
  const hits = [...text.matchAll(re)];
  if (hits.length !== 1) throw new BoardError(`${file} has ${hits.length} \`${key}: [\` blocks; expected exactly one`);
  const start = hits[0].index + hits[0][0].length - 1;
  let depth = 0;
  let quote = null;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "[") depth++;
    else if (c === "]" && --depth === 0) return [start, i + 1];
  }
  throw new BoardError(`${file}: the \`${key}\` block never closes`);
}

const block = (records) => (records.length ? `[\n${records.map((r) => `    ${JSON.stringify(r)}`).join(",\n")}\n  ]` : "[]");

// Rewrites the blocks of `keys` from board.dash and writes the file, after checking that the new text parses
// to exactly the data held in memory. The file is replaced whole (a temp file beside it, then a rename).
export function saveBoard(deps, board, keys) {
  let text = board.text;
  for (const key of keys) {
    const [a, b] = arrayRange(text, key, board.file);
    text = text.slice(0, a) + block(board.dash[key]) + text.slice(b);
  }
  const back = parseDash(text, board.file);
  if (JSON.stringify(back) !== JSON.stringify(board.dash)) {
    throw new BoardError(`${board.file}: the rewritten text does not parse to the same data; nothing written`);
  }
  const tmp = `${board.file}.board-tmp`;
  deps.fs.writeFileSync(tmp, text);
  deps.fs.renameSync(tmp, board.file);
  board.text = text;
}

// --- helpers -----------------------------------------------------------------------------

export function stamp(now) {
  const p = (n) => String(n).padStart(2, "0");
  return `${p(now.getMonth() + 1)}-${p(now.getDate())} ${p(now.getHours())}:${p(now.getMinutes())}`;
}

const lower = (s) => String(s ?? "").replace(/\s+/g, " ").trim().toLowerCase();
const words = (s) => new Set(String(s ?? "").toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []);
function similar(a, b) {
  const wa = words(a);
  const wb = words(b);
  if (wa.size < 3 || wb.size < 3) return false;
  let shared = 0;
  for (const w of wa) if (wb.has(w)) shared++;
  return shared >= 3 && shared / Math.min(wa.size, wb.size) >= 0.5;
}
const num = (id) => Number(String(id).replace(/\D/g, "")) || 0;
const nextId = (prefix, records) => `${prefix}${Math.max(0, ...records.map((r) => num(r.id))) + 1}`;
const cut = (s, n = 220) => (String(s).length > n ? `${String(s).slice(0, n - 1)}…` : String(s));
const need = (flags, name, verb) => {
  if (flags[name] === undefined || String(flags[name]).trim() === "") throw usage(`board ${verb} needs --${name}`);
  return String(flags[name]);
};
const list = (dash, key) => {
  if (!Array.isArray(dash[key])) throw new BoardError(`the page has no ${key}[] list`);
  return dash[key];
};
const taskOf = (dash, id) => {
  const t = list(dash, "tasks").find((x) => x.id === id);
  if (!t) throw usage(`the page has no task ${id}`);
  return t;
};
const addSub = (task, line) => {
  task.sub = [line, ...(Array.isArray(task.sub) ? task.sub : [])];
};
const quoted = (s) => (/^[“"]/.test(s) ? s : `“${s}”`);

// --- the verbs ---------------------------------------------------------------------------
// Each returns { lines, keys }: what to print, and which blocks changed (the caller saves them).

export function boardAsk(dash, flags, at) {
  const task = need(flags, "task", "ask");
  const question = need(flags, "question", "ask");
  const t = taskOf(dash, task);
  const asks = list(dash, "asks");
  const lines = [];
  const mine = asks.filter((a) => a.task === task);
  const earlier = mine.filter((a) => a.state === "answered" && a.answer);
  if (earlier.length) {
    lines.push(`${task} earlier answers:`);
    for (const a of earlier) lines.push(`  ${a.id} (${a.answered ?? "?"}): ${cut(a.question ?? "")} → ${cut(a.answer)}`);
  }
  const open = mine.filter((a) => a.state === "open");
  for (const a of open) lines.push(`WARNING: ${task} already has an open ask: ${a.id} (${a.asked ?? "?"}): ${cut(a.question ?? "")}`);
  const dup = mine.find((a) => lower(a.question) === lower(question));
  if (dup && !flags.again) {
    throw usage(`${lines.length ? `${lines.join("\n")}\n` : ""}refused: ${task} already has this question as ${dup.id} (${dup.state}); pass --again to ask it knowingly`);
  }
  for (const a of asks) {
    if (a.task === task || a.state !== "answered" || !a.answer) continue;
    if (similar(a.question, question)) lines.push(`similar answered ask ${a.id} (${a.task}, ${a.answered ?? "?"}): ${cut(a.question ?? "")} → ${cut(a.answer)}`);
  }
  for (const rule of Array.isArray(dash.standing) ? dash.standing : []) {
    if (similar(rule, question)) lines.push(`similar standing rule: ${rule}`);
  }
  const id = nextId("A", asks);
  const rec = { id, task, state: "open", asked: at, question };
  if (flags.options !== undefined) {
    const options = String(flags.options).split("|").map((s) => s.trim()).filter(Boolean);
    if (options.length) rec.options = options;
  }
  rec.facts = [];
  if (flags.facts !== undefined) {
    let facts;
    try {
      facts = JSON.parse(flags.facts);
    } catch (e) {
      throw usage(`--facts is not JSON: ${e.message}`);
    }
    if (!Array.isArray(facts)) throw usage("--facts is a JSON array of { label, text, kind, path }");
    rec.facts = facts;
  }
  rec.recommend = flags.recommend === undefined ? "" : String(flags.recommend);
  if (flags["no-hurry"]) rec.noHurry = true;
  asks.unshift(rec);
  addSub(t, `${id} ASKED ${at.slice(0, 5)}: ${question}`);
  lines.push(`asked ${id} on ${task}`);
  return { lines, keys: ["asks", "tasks"] };
}

export function boardAnswer(dash, positional, flags, at) {
  if (positional.length !== 1) throw usage("board answer takes one argument: the ask id");
  const id = positional[0];
  const answer = need(flags, "answer", "answer");
  const asks = list(dash, "asks");
  const a = asks.find((x) => x.id === id);
  if (!a) throw usage(`the page has no ask ${id}`);
  if (a.state === "answered" && a.answer) {
    throw usage(`${id} is already answered (${a.answered ?? "?"}): ${cut(a.answer)}; a new answer is a new ask`);
  }
  a.state = "answered";
  a.answer = answer;
  a.answered = at;
  const lines = [`answered ${id} on ${a.task}`];
  const t = list(dash, "tasks").find((x) => x.id === a.task);
  if (t) addSub(t, `${id} ANSWERED ${at.slice(0, 5)}: ${quoted(answer)}`);
  else lines.push(`note: the page has no task ${a.task}; no line added to its sub`);
  const still = asks.filter((x) => x.task === a.task && x.state === "open").map((x) => x.id);
  if (still.length) lines.push(`${a.task} still has open: ${still.join(", ")}`);
  return { lines, keys: ["asks", "tasks"] };
}

const TASK_FIELDS = ["title", "status", "who", "evidence", "blocked", "group"];

export function boardTask(dash, positional, flags, at, again) {
  const [sub, id, ...rest] = positional;
  const tasks = list(dash, "tasks");
  if (rest.length) throw usage("board task takes `new` or `set <T-id>`");
  if (sub === "new") {
    if (id !== undefined) throw usage("board task new takes no id: the page gives it");
    const title = need(flags, "title", "task new");
    const lines = [];
    const dup = tasks.find((t) => lower(t.title) === lower(title));
    if (dup && !again) throw usage(`refused: the page already has this title as ${dup.id} (${dup.status}); pass --again to add it knowingly`);
    for (const t of tasks) {
      if (t !== dup && String(t.status).toLowerCase() !== "done" && similar(t.title, title)) lines.push(`similar open task ${t.id} (${t.status}): ${cut(t.title)}`);
    }
    const rec = { id: nextId("T", tasks), day: at, origin: flags.origin ?? "added" };
    if (flags["task-group"] !== undefined) rec.group = String(flags["task-group"]);
    Object.assign(rec, { title, status: flags.status ?? "open" });
    if (flags.who !== undefined) rec.who = String(flags.who);
    Object.assign(rec, { evidence: flags.evidence ?? "-", reports: [], sub: [] });
    if (flags.sub !== undefined) rec.sub = [String(flags.sub)];
    tasks.unshift(rec);
    lines.push(`added ${rec.id}: ${cut(title, 100)}`);
    return { lines, keys: ["tasks"] };
  }
  if (sub === "set") {
    if (id === undefined) throw usage("board task set takes the task id");
    const t = taskOf(dash, id);
    const lines = [];
    let changed = false;
    for (const f of TASK_FIELDS) {
      const v = flags[f === "group" ? "task-group" : f];
      if (v === undefined) continue;
      if (f === "title" && String(v).trim() === "") throw usage("a task needs a title");
      const old = t[f];
      if (String(v) === "" && f !== "title" && f !== "status") delete t[f];
      else t[f] = String(v);
      if (old !== t[f]) lines.push(`${id} ${f}: ${cut(old ?? "(none)", 80)} → ${cut(t[f] ?? "(none)", 80)}`);
      changed = true;
    }
    if (flags.sub !== undefined) {
      addSub(t, String(flags.sub));
      lines.push(`${id} sub line added`);
      changed = true;
    }
    if (!changed) throw usage(`board task set ${id} needs a field: --${TASK_FIELDS.map((f) => (f === "group" ? "task-group" : f)).join(", --")} or --sub`);
    return { lines, keys: ["tasks"] };
  }
  throw usage("board task takes `new` or `set <T-id>`");
}

export function boardReport(deps, dash, positional, flags) {
  if (positional.length !== 1) throw usage("board report takes one argument: the task id");
  const t = taskOf(dash, positional[0]);
  const label = need(flags, "label", "report");
  const p = need(flags, "path", "report");
  const key = (s) => String(s).replace(/\\/g, "/").toLowerCase();
  if (!Array.isArray(t.reports)) t.reports = [];
  const dup = t.reports.find((r) => key(r.path) === key(p));
  if (dup) throw usage(`refused: ${t.id} already lists ${dup.path} as "${dup.label}"`);
  t.reports.push({ label, path: p });
  const lines = [`${t.id} report added: ${label}`];
  if (/^([A-Za-z]:[\\/]|\/)/.test(p) && !deps.fs.existsSync(p.replace(/#.*$/, ""))) {
    lines.push("note: that file is not on disk yet; the page shows it as not written yet");
  }
  return { lines, keys: ["tasks"] };
}
