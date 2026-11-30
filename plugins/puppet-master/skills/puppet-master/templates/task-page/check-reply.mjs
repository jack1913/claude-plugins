// check-reply.mjs: compares the master's last reply with the task page (tasks.js) and lists what disagrees:
//   - a report path the reply names whose file is not on disk (a path the page lists for a task that is not done is
//     its expected future report: flagged only when the reply calls it written or ready),
//   - "nothing waits" while the page holds an open ask,
//   - an ask id (A12) the page does not have,
//   - a task id (T7) called done while the page says it is running, or called running while the page says done.
//     Only an explicit, present-tense status claim counts ("T7 is done", "T7: running", "T7 done"), and only the
//     latest one per id; "T7 was running", "once T7 is done" and "T7 finished searching" are no claim.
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
// a reply's words that make a path "ready" (or "not yet"): the sentence holding the path is read for them
const READY = /\b(?:is|are)\s+(?:now\s+)?(?:written|ready|saved|available|complete|done)\b|\b(?:written|saved)\s+(?:at|to)\b|\bready\s*[:@]|\bready\s+(?:at|for)\b|\bhas\s+been\s+(?:written|saved)\b/i;
const FUTURE = /\b(?:will|would|going\s+to|to\s+be\s+(?:written|saved)|not\s+(?:yet\s+)?written|once|when|until|goes\s+to)\b/i;
// words before a task id that make a claim a condition or a plan, not a statement
const HYPOTHETICAL = /\b(?:when|once|until|if|after|before|will|would|should|can)\b/i;
// An explicit, present-tense claim: the id, then "is/are/now/still/stays/remains", ":" or a dash (or nothing), then a
// state word that ends the claim (a gerund, an object or "searching" after it makes it an action, not a state).
const CLAIM = /\b(T\d{1,6})\b\s*(?:\([^)\n]{0,30}\)\s*)?(?:[:—–-]\s*|(?:(?:is|are|stays|remains|now|still|'s|’s)\s+)+|)(done|finished|completed?|running)\b(?=\s*(?:$|[.,;:)!—–-]|\s(?:and|but|now|on|in|according|per)\b))/gim;
const MAX_FINDINGS = 8;

// [start, end) of the sentence of the reply that holds [i, i+len): a sentence ends at . ! ? before a space, or at a line break
function sentenceAt(text, i, len = 0) {
  let start = 0;
  let end = text.length;
  for (const m of text.matchAll(/[.!?](?=\s)|\n/g)) {
    if (m.index < i) start = m.index + 1;
    else if (m.index >= i + len) {
      end = m.index;
      break;
    }
  }
  return [start, end];
}

const slash = (p) => String(p ?? "").replace(/#.*$/, "").replace(/\\/g, "/").toLowerCase();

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

  const dash = dashOf(String(tasksText ?? ""));
  // the report paths the page lists, with the status of the task that lists each
  const listed = new Map();
  for (const t of Array.isArray(dash?.tasks) ? dash.tasks : []) {
    for (const r of Array.isArray(t.reports) ? t.reports : []) {
      listed.set(slash(r.path), String(t.status ?? "").toLowerCase().replace(/[\s_]+/g, "-"));
    }
  }
  for (const m of text.matchAll(PATH_RE)) {
    const raw = m[0];
    if (exists(raw.replace(/\\/g, "/"))) continue;
    const status = listed.get(slash(raw));
    if (status !== undefined && status !== "done" && status !== "pending-report") {
      // the expected future report of a task still at work: flagged only when the reply calls it written or ready
      const [a, b] = sentenceAt(text, m.index, raw.length);
      const sentence = text.slice(a, b);
      if (!READY.test(sentence) || FUTURE.test(sentence)) continue;
    }
    add("report-missing", `named report path not on disk: ${raw}`);
  }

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
  const latest = new Map(); // the reply's last explicit claim per task id
  for (const m of text.matchAll(CLAIM)) {
    const [a] = sentenceAt(text, m.index);
    if (HYPOTHETICAL.test(text.slice(a, m.index))) continue;
    latest.set(m[1], m[2].toLowerCase());
  }
  for (const [id, word] of latest) {
    const task = byId.get(id);
    if (!task) continue;
    const status = norm(task.status);
    const disagrees = DONE.test(word) ? status !== "done" && status !== "pending-report" : status !== "running";
    if (disagrees) add("task-state", `the reply calls ${id} ${word}; the page says ${status}`);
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
