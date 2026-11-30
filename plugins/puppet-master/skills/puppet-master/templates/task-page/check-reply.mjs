// check-reply.mjs: compares the master's last reply with the task page (tasks.js) and lists what disagrees:
//   - a report path the reply names whose file is not on disk,
//   - "nothing waits" while the page holds an open ask,
//   - an ask id (A12) the page does not have,
//   - a task id (T7) called done while the page says it is running, or called running while the page says done.
// The mod's turn.complete hook runs it after every reply of the master's session (hooks/puppet-mod.js).
//   node check-reply.mjs --tasks <tasks.js> --reply <file holding the reply text>
// prints {"findings":[{kind,text}]} and exits 0; exit 2, with a message on stderr, when a file cannot be read.
// No tasks.js data (an empty or unparseable file): only the file checks run.
import fs from "node:fs";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

// a drive path (C:\x\r.html, C:/x/r.html) or a POSIX path (/x/r.html, not the tail of a URL) ending in .html or .md
const PATH_RE = /(?:[A-Za-z]:[\\/]|(?<![\w:./\\])\/)[^\s"'`<>|*?()[\]]*?\.(?:html?|md)(?![\w])/g;
const DONE = /\b(?:done|finished|completed?)\b/i;
const MAX_FINDINGS = 8;

function dashOf(text) {
  try {
    const sandbox = { window: {} };
    vm.runInNewContext(text, sandbox, { timeout: 1000 });
    return sandbox.window.DASH ?? null;
  } catch {
    return null;
  }
}

export function checkReply({ reply, tasksText, exists = (p) => fs.existsSync(p) }) {
  const findings = [];
  const add = (kind, text) => {
    if (!findings.some((f) => f.kind === kind && f.text === text)) findings.push({ kind, text });
  };
  const text = String(reply ?? "");

  for (const m of text.matchAll(PATH_RE)) {
    const raw = m[0];
    if (!exists(raw.replace(/\\/g, "/"))) add("report-missing", `named report path not on disk: ${raw}`);
  }

  const dash = dashOf(String(tasksText ?? ""));
  if (!dash || (!Array.isArray(dash.asks) && !Array.isArray(dash.tasks))) return findings.slice(0, MAX_FINDINGS);
  const asks = Array.isArray(dash.asks) ? dash.asks : [];
  const tasks = Array.isArray(dash.tasks) ? dash.tasks : [];

  const open = asks.filter((a) => a.state !== "answered");
  if (/\bnothing (?:waits|is waiting)\b/i.test(text) && open.length > 0) {
    add("nothing-waits", `the reply says nothing waits; the page has ${open.length} open ask${open.length === 1 ? "" : "s"}: ${open.map((a) => a.id).join(", ")}`);
  }

  const askIds = new Set(asks.map((a) => a.id));
  for (const id of new Set(text.match(/\bA\d{1,6}\b/g) ?? [])) {
    if (!askIds.has(id)) add("unknown-ask", `the reply names ${id}; the page has no such ask`);
  }

  const byId = new Map(tasks.map((t) => [t.id, t]));
  const norm = (s) => String(s ?? "").toLowerCase().replace(/[\s_]+/g, "-");
  // a task id, then up to 40 characters of the same sentence (no other id in between), then a state word
  for (const m of text.matchAll(/\b(T\d{1,6})\b((?:(?!\bT\d)[^.\n]){0,40}?)\b(done|finished|completed?|running)\b/gi)) {
    const task = byId.get(m[1]);
    if (!task) continue;
    const status = norm(task.status);
    const word = m[3].toLowerCase();
    const disagrees = DONE.test(word) ? status !== "done" && status !== "pending-report" : status !== "running";
    if (disagrees) add("task-state", `the reply calls ${m[1]} ${word}; the page says ${status}`);
  }
  return findings.slice(0, MAX_FINDINGS);
}

function main(argv) {
  const arg = (n) => {
    const i = argv.indexOf(n);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const tasksFile = arg("--tasks");
  const replyFile = arg("--reply");
  if (!tasksFile || !replyFile) {
    console.error("usage: check-reply.mjs --tasks <tasks.js> --reply <file>");
    return 2;
  }
  let tasksText, reply;
  for (const f of [tasksFile, replyFile]) {
    try {
      const t = fs.readFileSync(f, "utf8");
      if (f === tasksFile) tasksText = t;
      else reply = t;
    } catch (e) {
      console.error(`check-reply: cannot read ${f}: ${e.message}`);
      return 2;
    }
  }
  console.log(JSON.stringify({ findings: checkReply({ reply, tasksText }) }));
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = main(process.argv.slice(2));
