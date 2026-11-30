// puppet-mod.js: the puppet-master mod. In a session where it was switched on, it compacts
// that session, switches its model and effort, or (for a worker only) clears it, when the
// master's helper writes a request for it. Off unless switched on: a session does nothing
// here until the user said yes at the session-start question, set `self_compact` to `on`, or
// the master's helper wrote an opt-in for that session (`spawn --self-compact`,
// `adopt --self-compact`).
//
// The switch is session-only: no settings file is written. A `turn.step` hook names the
// override's model and effort on every main-loop model request (subagents keep theirs). The
// status line the user's `statusLine` command draws and the session's own self-report keep the
// launch model; the mod's own line under the prompt (`$.ui.status`) names the switch, and the
// transcript's api-request records, which the helper's `list` reads, show the one sent.
//
// What it reads and writes, all in one folder (`<config dir>/puppet-master/mod`, or
// PUPPET_MOD_DIR): heartbeat/<session>.json (written every tick), optin/<session>.json and
// roles/<session>.json (the helper's), requests/<session>.json (the helper's), acks/<nonce>.json,
// overrides/<session>.json (the switch; carried to the new session id after a clear).
// It calls $.session.id, usage, compact, $.command.run, $.ui.ask, $.ui.status, $.config.list and set, $.fs,
// $.env, and one $.process.run (`claude agents --json`, to learn whether it runs in a window
// or a worker before it asks). No shell, no network.
//
// The task-page channel (T53), in the master's session only and only where the mod is on: inbox/<session>/<nonce>.json
// (written by the board server, templates/task-page/board-server.mjs) holds one message the user sent from the page;
// the mod checks it, submits its line as a prompt of its own ($.prompt.submit, framed as a plugin message, never as
// the user's typing) and writes acks/<nonce>.json. And when board/<session>.json ({ "dir": the board folder,
// "port": 8747 }) exists, the mod starts the board server as a child ($.process.spawn, no shell) that lives with the
// session; the child is restarted at most every 30 s when it exits.

import { claudeProbePaths, resolveClaude } from "../skills/puppet-master/scripts/claude-bin.mjs";

const VERSION = "0.1.0";
const TICK_MS = 3000;
const ASK_DELAY_MS = 5000;
const ASK_TIMEOUT_MS = 20000;
// A request older than this is answered "stale" and never run.
const REQUEST_MAX_AGE_MS = 5 * 60 * 1000;
// A prompt submitted within this long ago, with no turn started yet, counts as work arriving.
const PROMPT_GRACE_MS = 10000;
const CONFIG_KEY = "puppet-master.self_compact";
// The channel: what a page message may say (board-server.mjs builds the same forms), its size, and the board's retry.
const INBOX_LINE = /^(?:A\d{1,6} (?:grill answer|answer) \(task page\)|T\d{1,6}[a-z]? (?:start|wait|request (?:commit|push|jira)) \(task page\))(?:: [^\r\n]*)?$/;
const INBOX_LINE_MAX = 2000;
const BOARD_RETRY_MS = 30000;
const BOARD_PORT = 8747;
const NONCE_RE = /^[A-Za-z0-9-]{4,64}$/;

const ASK_QUESTION =
  "puppet-master: may the master compact this session, and switch its model and effort for a job (this session only), when it asks (a worker session it may also clear between jobs)?";
const ASK_YES = "Yes, this session (Recommended)";
const ASK_ALWAYS = "Yes, always on this machine";
const ASK_NO = "No";
const ASK_NEVER = "No, and don't ask again on this machine";

const slash = (p) => String(p).replace(/\\/g, "/").replace(/\/+$/, "");

async function modDir($, st) {
  if (st.dir) return st.dir;
  const override = await $.env.get("PUPPET_MOD_DIR");
  if (override) return (st.dir = slash(override));
  const cfg = await $.env.get("CLAUDE_CONFIG_DIR");
  if (cfg) return (st.dir = `${slash(cfg)}/puppet-master/mod`);
  const home = (await $.env.get("USERPROFILE")) || (await $.env.get("HOME"));
  if (!home) throw new Error("no CLAUDE_CONFIG_DIR, USERPROFILE or HOME: cannot find the puppet-master mod folder");
  return (st.dir = `${slash(home)}/.claude/puppet-master/mod`);
}

// A JSON file's value; null when it is missing, empty or `{}` (a handled request is blanked).
async function readJson($, file) {
  if (!(await $.fs.exists(file))) return null;
  const text = (await $.fs.read(file)).trim();
  if (text === "" || text === "{}") return null;
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`${file} is not valid JSON: ${err.message}`);
  }
}

const writeJson = ($, file, value) => $.fs.write(file, `${JSON.stringify(value, null, 2)}\n`);

// What a switch may name: a model alias or a claude-* id (an optional [1m]), and one of the five
// effort levels. Anything else is refused, in a request and in an override file alike.
const MODEL_RE = /^(?:opus|sonnet|haiku|claude-[a-z0-9.-]+)(?:\[1m\])?$/;
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

function checkOverride(v) {
  if (typeof v.model !== "string" || !MODEL_RE.test(v.model)) {
    throw new Error(`model must be opus, sonnet, haiku or a claude-* id, got ${JSON.stringify(v.model ?? null)}`);
  }
  if (!EFFORTS.includes(v.effort)) throw new Error(`effort must be one of ${EFFORTS.join(", ")}, got ${JSON.stringify(v.effort ?? null)}`);
  return { model: v.model, effort: v.effort };
}

// The `self_compact` row: ask (default), on or off. A missing row is "off": silence never runs.
async function readMode($) {
  const row = (await $.config.list()).find((r) => r.key === CONFIG_KEY);
  if (!row) return "off";
  return row.value === "on" || row.value === "off" || row.value === "ask" ? row.value : "off";
}

export function register(on) {
  const st = {
    dir: null,
    timer: false,
    asked: false,
    askedYes: false,
    askState: null,
    startedAt: null,
    turnRunning: false,
    promptAt: null,
    lastError: null,
    loggedErrors: new Set(),
    handled: new Set(),
    // The switch: the override file's value for this session, whether it applies (the mod is
    // switched on), whether it was read since this module loaded, and the session id it was read for.
    override: null,
    overrideOn: false,
    // The line this mod last pinned with $.ui.status (undefined: none), so a tick that changes
    // nothing makes no call.
    shown: undefined,
    ready: false,
    lastSid: null,
    // The board server child: { running, port, retryAt, session }, or null before it was first started.
    board: null,
    // The findings of the last reply check, as the text the next prompt carries; null when none are waiting.
    findings: null,
  };

  // The switch. On the main loop only: a subagent keeps the model and effort it was given.
  // Before the first tick after a load or reload, the override is read here once.
  on("turn.step", async function* ($, e, next) {
    if (e.agentId !== undefined) return yield* next(e);
    let ov = null;
    try {
      if (!st.ready) await refresh($, st);
      ov = st.overrideOn ? st.override : null;
    } catch (err) {
      await fail($, st, err);
    }
    if (ov === null) return yield* next(e);
    return yield* next({ ...e, model: ov.model, effort: ov.effort });
  });

  on("turn.start", async ($, e, next) => {
    st.turnRunning = true;
    st.promptAt = null;
    return next(e);
  });
  on("turn.complete", async ($, e, next) => {
    st.turnRunning = false;
    st.promptAt = null;
    const result = await next(e);
    // The master's reply against the task page (A214 (b)): never stops the turn's end.
    try {
      await checkReply($, st, e);
    } catch (err) {
      await fail($, st, err);
    }
    return result;
  });
  // Observes only, but for one thing: the findings of the last reply check ride along, once, as hidden
  // context. Whatever happens here, the user's prompt goes on.
  on("prompt.submit", async ($, e, next) => {
    try {
      st.promptAt = await $.clock.now();
    } catch (err) {
      await fail($, st, err);
    }
    if (st.findings !== null) {
      const context = st.findings;
      st.findings = null;
      return next({ ...e, context: [...(e.context ?? []), context] });
    }
    return next(e);
  });

  on("session.start", async ($, e, next) => {
    if (!st.timer) {
      st.timer = true;
      st.startedAt = await $.clock.now();
      $.clock.every(TICK_MS, () => tick($, st));
    }
    // The question comes after the start, never inside it: the start waits on its hooks.
    if (!st.asked && e.isInteractive && e.surface === "terminal") {
      st.asked = true;
      $.clock.after(ASK_DELAY_MS, () => askAtStart($, st));
    }
    return next(e);
  });
}

async function fail($, st, err) {
  st.lastError = String((err && err.message) || err);
  if (st.loggedErrors.has(st.lastError)) return;
  st.loggedErrors.add(st.lastError);
  $.ui.log(`puppet-master mod: ${st.lastError}`);
}

// The argv prefix that starts claude, from the resolver the helper uses (skills/puppet-master/scripts/claude-bin.mjs):
// PUPPET_CLAUDE_BIN, on Windows claude.exe or the program an npm claude.cmd shim runs, else `claude`. The module is
// imported with an import declaration, as `claude plugin validate` asks of a hooks module (a dynamic import() is
// refused). The resolver is synchronous and $.fs is not, so the files it may look at are read first.
async function claudeArgv($) {
  // literal names, as `claude plugin validate` asks, so the variables the mod reads can be listed
  const env = {
    PUPPET_CLAUDE_BIN: await $.env.get("PUPPET_CLAUDE_BIN"),
    PUPPET_NODE_BIN: await $.env.get("PUPPET_NODE_BIN"),
    PATH: (await $.env.get("PATH")) || (await $.env.get("Path")),
  };
  const os = await $.env.get("OS");
  // Windows always sets OS=Windows_NT; elsewhere the runtime's own platform name, if it has one
  const platform = os === "Windows_NT" ? "win32" : (globalThis.process?.platform ?? "posix");
  const present = new Map();
  for (const p of claudeProbePaths(env, platform)) {
    if (await $.fs.exists(p)) present.set(p, p.toLowerCase().endsWith(".exe") ? "" : await $.fs.read(p));
  }
  return resolveClaude({
    env, platform,
    exists: (p) => present.has(p),
    readText: (p) => present.get(p) ?? null,
    nodeBin: env.PUPPET_NODE_BIN || "node",
  }).argv;
}

// This session's own `kind` in `claude agents --json`: interactive (a window the user
// opened) or background (a worker), null when it cannot be told. A background session
// cannot answer a dialog and would sit `waiting` behind it (probe, 2026-11-04), and
// `isInteractive` and `surface` are true there too, so they say nothing.
async function ownKind($, sid) {
  const argv = await claudeArgv($);
  const r = await $.process.run([...argv, "agents", "--json"], { timeoutMs: 20000 });
  if (r.exitCode !== 0) throw new Error(`claude agents --json exited ${r.exitCode}`);
  const own = JSON.parse(r.stdout).find((a) => a.sessionId === sid);
  return own ? (own.kind ?? null) : null;
}

// The session-start question. Only in mode `ask`, only in a window the user opened, and not
// for a session the master already opted in. A dismissal, a rejection or no answer in time
// is "off for this session".
async function askAtStart($, st) {
  try {
    if ((await readMode($)) !== "ask") return;
    const dir = await modDir($, st);
    const sid = await $.session.id();
    if ((await readJson($, `${dir}/optin/${sid}.json`)) || (await readJson($, `${dir}/roles/${sid}.json`))) {
      st.askState = "skipped-adopted";
      return;
    }
    let kind = null;
    try {
      kind = await ownKind($, sid);
    } catch (err) {
      await fail($, st, `cannot tell whether this session is a window or a worker: ${(err && err.message) || err}`);
    }
    if (kind !== "interactive") {
      st.askState = kind === "background" ? "skipped-background" : "skipped-unknown";
      return;
    }
    let answer;
    try {
      answer = await Promise.race([
        $.ui.ask(ASK_QUESTION, [ASK_YES, ASK_ALWAYS, ASK_NO, ASK_NEVER]),
        $.clock.sleep(ASK_TIMEOUT_MS).then(() => null),
      ]);
    } catch (err) {
      await fail($, st, `the start question was not answered: ${(err && err.message) || err}`);
      return;
    }
    st.askState = answer === null ? "timed-out" : answer === ASK_YES ? "yes" : answer === ASK_ALWAYS ? "always" : answer === ASK_NO ? "no" : answer === ASK_NEVER ? "never" : "other";
    if (answer === ASK_YES) st.askedYes = true;
    else if (answer === ASK_ALWAYS) {
      st.askedYes = true;
      const r = await $.config.set({ key: CONFIG_KEY, value: "on" });
      if (r && r.deny) await fail($, st, `could not save self_compact=on: ${r.deny}`);
    } else if (answer === ASK_NEVER) {
      const r = await $.config.set({ key: CONFIG_KEY, value: "off" });
      if (r && r.deny) await fail($, st, `could not save self_compact=off: ${r.deny}`);
    }
  } catch (err) {
    await fail($, st, err);
  }
}

async function tick($, st) {
  try {
    await poll($, st);
  } catch (err) {
    await fail($, st, err);
  }
}

// What this session is switched to, and whether the mod is on. A new session id (a /clear,
// whoever ran it) takes the old id's override with it, as a /model choice outlives a /clear.
async function refresh($, st) {
  const dir = await modDir($, st);
  const sid = await $.session.id();
  const mode = await readMode($);
  const optin = await readJson($, `${dir}/optin/${sid}.json`);
  const role = (await readJson($, `${dir}/roles/${sid}.json`))?.role ?? null;
  // `off` is the user's veto: it beats a session answer and the master's opt-in alike.
  let source = null;
  if (mode !== "off") {
    if (st.askedYes) source = "asked";
    else if (mode === "on") source = "config";
    else if (optin) source = "optin";
  }
  const file = `${dir}/overrides/${sid}.json`;
  if (st.lastSid !== null && st.lastSid !== sid && !(await readJson($, file))) {
    const old = await readJson($, `${dir}/overrides/${st.lastSid}.json`);
    if (old) await writeJson($, file, { ...old, carriedFrom: st.lastSid });
  }
  st.lastSid = sid;
  const raw = await readJson($, file);
  let override = null;
  if (raw) {
    try {
      override = checkOverride(raw);
    } catch (err) {
      await fail($, st, `ignored ${file}: ${err.message}`);
    }
  }
  st.override = override;
  st.overrideOn = source !== null;
  st.ready = true;
  await showSwitch($, st);
  return { dir, sid, mode, optin, role, source };
}

// The mod's own status line under the prompt: the switch in force, since the status line the
// user's `statusLine` command draws keeps naming the launch model. `--reset`, mode `off` and a
// session with no override clear it. One call only when the line changes.
async function showSwitch($, st) {
  const line = st.overrideOn && st.override ? `puppet-master: switched to ${st.override.model} ${st.override.effort}` : undefined;
  if (line === st.shown) return;
  st.shown = line;
  try {
    $.ui.status(line);
  } catch (err) {
    await fail($, st, `status line: ${(err && err.message) || err}`);
  }
}

// The board server for this session, started when board/<session>.json names a board folder. A child lives as long as
// the loop that reads it, so the loop runs on after this call returns; the mod unloading ends it.
async function ensureBoard($, st, { dir, sid, source, now }) {
  if (source === null) return;
  const cfg = await readJson($, `${dir}/board/${sid}.json`);
  if (cfg === null) return;
  if (st.board && (st.board.running || now < st.board.retryAt)) return;
  if (typeof cfg.dir !== "string" || cfg.dir === "") throw new Error(`board/${sid}.json needs "dir", the board folder`);
  const port = cfg.port === undefined ? BOARD_PORT : cfg.port;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error(`board/${sid}.json: port must be 1024 to 65535, got ${JSON.stringify(cfg.port)}`);
  const bin = (await $.env.get("PUPPET_NODE_BIN")) || "node";
  const script = `${slash($.plugin.root)}/skills/puppet-master/templates/task-page/board-server.mjs`;
  const board = (st.board = { running: true, port, retryAt: 0, session: sid });
  void (async () => {
    try {
      for await (const piece of $.process.spawn({ argv: [bin, script, "--dir", cfg.dir, "--session", sid, "--mod-dir", dir, "--port", String(port)] })) {
        if (piece && piece.stream === "stderr" && piece.text) await fail($, st, `board server: ${String(piece.text).trim()}`);
      }
    } catch (err) {
      await fail($, st, `board server: ${(err && err.message) || err}`);
    } finally {
      board.running = false;
      board.retryAt = (await $.clock.now()) + BOARD_RETRY_MS;
    }
  })();
}

// The reply check (A214 (b)), in the master's session: where board/<session>.json names the board folder, the
// session's final answer is written to reply/<session>.txt and compared with that folder's tasks.js by
// templates/task-page/check-reply.mjs. Findings give one dim line (not sent to the model) and wait, as text, to
// ride with the next prompt as hidden context. A subagent's end, an interrupted turn and an empty answer are skipped.
async function checkReply($, st, e) {
  if (e.agentId !== undefined || e.reason !== "answer" || typeof e.answer !== "string" || e.answer.trim() === "") return;
  const dir = await modDir($, st);
  const sid = await $.session.id();
  const cfg = await readJson($, `${dir}/board/${sid}.json`);
  if (cfg === null || typeof cfg.dir !== "string" || cfg.dir === "") return;
  const replyFile = `${dir}/reply/${sid}.txt`;
  await $.fs.write(replyFile, e.answer);
  const bin = (await $.env.get("PUPPET_NODE_BIN")) || "node";
  const script = `${slash($.plugin.root)}/skills/puppet-master/templates/task-page/check-reply.mjs`;
  const r = await $.process.run([bin, script, "--tasks", `${slash(cfg.dir)}/tasks.js`, "--reply", replyFile], { timeoutMs: 10000 });
  if (r.exitCode !== 0) throw new Error(`reply check exited ${r.exitCode}: ${String(r.stderr).trim().slice(0, 200)}`);
  const findings = JSON.parse(r.stdout).findings;
  if (!Array.isArray(findings) || findings.length === 0) return;
  const n = findings.length;
  $.ui.log(`puppet-master reply check: ${n} finding${n === 1 ? "" : "s"}: ${findings.map((f) => f.text).join("; ").replace(/\s+/g, " ").slice(0, 400)}`);
  st.findings =
    `puppet-master reply check: your last reply disagrees with the task page. Fix the page or say what changed, before anything else:\n` +
    findings.map((f) => `- ${f.text}`).join("\n");
}

// One message a tick from inbox/<session>/, the oldest first, submitted as a prompt. A message is refused when its
// line is not one of the page's closed forms, stale (over 5 minutes) or the mod is not on in this session; every
// message, taken or refused, gets an ack the page reads, and its file is blanked like a handled request.
async function pumpInbox($, st, { dir, sid, source, now }) {
  const folder = `${dir}/inbox/${sid}`;
  if (!(await $.fs.exists(folder))) return;
  const entries = (await $.fs.list(folder))
    .filter((e) => e.kind === "file" && e.name.endsWith(".json") && !st.handled.has(`inbox:${e.name.slice(0, -5)}`))
    .sort((a, b) => a.mtimeMs - b.mtimeMs || (a.name < b.name ? -1 : 1));
  for (const e of entries) {
    const nonce = e.name.slice(0, -5);
    const file = `${folder}/${e.name}`;
    const msg = await readJson($, file);
    if (msg === null) {
      st.handled.add(`inbox:${nonce}`);
      continue;
    }
    const done = async (body) => {
      st.handled.add(`inbox:${nonce}`);
      await $.fs.write(file, "{}");
      await writeJson($, `${dir}/acks/${nonce}.json`, { nonce, action: "say", sessionId: sid, at: now, ...body });
    };
    if (!NONCE_RE.test(nonce) || msg.nonce !== nonce || typeof msg.text !== "string" || [...msg.text].length > INBOX_LINE_MAX || !INBOX_LINE.test(msg.text)) {
      await done({ ok: false, outcome: "refused-message", detail: "not one of the task page's message forms" });
      continue;
    }
    if (typeof msg.at !== "number" || now - msg.at > REQUEST_MAX_AGE_MS) {
      await done({ ok: false, outcome: "stale" });
      continue;
    }
    if (source === null) {
      await done({ ok: false, outcome: "not-enabled", detail: "the mod is not switched on in this session" });
      continue;
    }
    try {
      // Not awaited: a prompt "runs once the session is idle", so the call may last as long as a turn.
      Promise.resolve($.prompt.submit({ text: msg.text })).catch((err) => fail($, st, `prompt submit: ${(err && err.message) || err}`));
    } catch (err) {
      await done({ ok: false, outcome: "rejected", detail: String((err && err.message) || err) });
      continue;
    }
    await done({ ok: true, outcome: "queued" });
    return;
  }
}

async function poll($, st) {
  const { dir, sid, mode, optin, role, source } = await refresh($, st);
  const now = await $.clock.now();
  const beat = () =>
    writeJson($, `${dir}/heartbeat/${sid}.json`, {
      sessionId: sid,
      version: VERSION,
      startedAt: st.startedAt,
      beat: now,
      mode,
      enabled: source !== null,
      source,
      role,
      ask: st.askState,
      turnRunning: st.turnRunning,
      // The model and effort every main-loop request is sent with; null when none applies.
      override: st.overrideOn ? st.override : null,
      lastError: st.lastError,
      board: st.board ? { running: st.board.running, port: st.board.port } : null,
    });
  await beat();
  // The channel never stops a compact, clear or switch request below: its own failure is logged and the tick goes on.
  try {
    await ensureBoard($, st, { dir, sid, source, now });
    await pumpInbox($, st, { dir, sid, source, now });
  } catch (err) {
    await fail($, st, err);
  }

  const file = `${dir}/requests/${sid}.json`;
  const req = await readJson($, file);
  if (req === null) return;
  const blank = () => $.fs.write(file, "{}");
  const ack = (body) => writeJson($, `${dir}/acks/${req.nonce}.json`, { nonce: req.nonce, action: req.action, sessionId: sid, at: now, ...body });

  if (typeof req.nonce !== "string" || !/^[A-Za-z0-9-]{4,64}$/.test(req.nonce) || !["compact", "clear", "switch"].includes(req.action)) {
    await blank();
    throw new Error(`ignored a request with no valid nonce or action in ${file}`);
  }
  if (st.handled.has(req.nonce)) return blank();
  if (req.sessionId !== sid) {
    st.handled.add(req.nonce);
    await ack({ ok: false, outcome: "wrong-session", detail: `request is for ${req.sessionId}` });
    return blank();
  }
  if (typeof req.requestedAt !== "number" || now - req.requestedAt > REQUEST_MAX_AGE_MS) {
    st.handled.add(req.nonce);
    await ack({ ok: false, outcome: "stale", detail: st.lastError ?? undefined });
    return blank();
  }
  if (source === null) {
    st.handled.add(req.nonce);
    await ack({ ok: false, outcome: "not-enabled", detail: `self_compact is ${mode} and no opt-in for this session` });
    return blank();
  }

  const promptSoon = st.promptAt !== null && now - st.promptAt < PROMPT_GRACE_MS;

  // switch: written between turns only. While a turn runs the request waits, retried each tick
  // until it goes stale, so a switch the master asks for its own session lands when its turn ends.
  if (req.action === "switch") {
    let next = null;
    if (req.reset !== true) {
      try {
        next = checkOverride(req);
      } catch (err) {
        st.handled.add(req.nonce);
        await ack({ ok: false, outcome: "refused-value", detail: err.message });
        return blank();
      }
    }
    if (st.turnRunning || promptSoon) {
      st.lastError = "switch waiting: a turn is running or a prompt just arrived";
      return;
    }
    const previous = st.override;
    const file = `${dir}/overrides/${sid}.json`;
    if (next) await writeJson($, file, { ...next, at: now, nonce: req.nonce });
    else await $.fs.write(file, "{}");
    st.override = next;
    await showSwitch($, st);
    st.handled.add(req.nonce);
    // The heartbeat names the new switch before the ack, so the helper's next read sees it.
    await beat();
    await ack({ ok: true, outcome: next ? "switched" : "reset", model: next?.model ?? null, effort: next?.effort ?? null, previous });
    return blank();
  }

  if (req.action === "compact") {
    let before;
    try {
      before = (await $.session.usage()).context.tokens ?? null;
      const r = await $.session.compact({ instructions: typeof req.focus === "string" ? req.focus : "" });
      st.handled.add(req.nonce);
      if (r && r.skip) await ack({ ok: false, outcome: "vetoed", detail: "a hook vetoed the compaction" });
      else await ack({ ok: true, outcome: "compacted", tokensBefore: r?.tokensBefore ?? before, tokensAfter: r?.tokensAfter ?? null });
      return blank();
    } catch (err) {
      // A turn is running: keep the request and retry on the next tick, until it is stale.
      st.lastError = `compact rejected: ${(err && err.message) || err}`;
      return;
    }
  }

  // clear: a worker the master named, idle right now, never queued.
  if (role !== "worker" || req.role !== "worker") {
    st.handled.add(req.nonce);
    await ack({ ok: false, outcome: "refused-role", detail: `role ${role ?? "unknown"}: clear is for a worker the master adopted` });
    return blank();
  }
  if (st.turnRunning || promptSoon) {
    st.handled.add(req.nonce);
    await ack({ ok: false, outcome: "busy", detail: "a turn is running or a prompt just arrived; not clearing" });
    return blank();
  }
  st.handled.add(req.nonce);
  await blank();
  let outcome;
  try {
    outcome = await $.command.run({ command: "clear", args: "" });
  } catch (err) {
    await ack({ ok: false, outcome: "rejected", detail: String((err && err.message) || err) });
    return;
  }
  const newId = await $.session.id();
  // The cleared session has a new id: carry the opt-in and the role over to it.
  if (newId !== sid) {
    if (optin) await writeJson($, `${dir}/optin/${newId}.json`, optin);
    await writeJson($, `${dir}/roles/${newId}.json`, { role });
  }
  await ack({ ok: true, outcome: "cleared", newSessionId: newId, text: outcome?.text ?? "" });
}
