# Start of the day

Read this first, when this skill starts, and do it. Read it again when the user names a new session for your care.
When the user tells you to take over from a master stopped by a usage limit, skip "On start" and
do "A stand-in master" below.

## Contents

- On start
- A stand-in master

## On start

1. If this skill's base directory is a copy under `.claude/skills/` rather than the plugin cache,
   tell the user once that it is a hand-installed copy and may lag the plugin.
   Then check `PUPPET_ROOT`: when it is unset (and the plugin option `puppet_root` is empty), stop and ask the
   user for the root folder before anything else; the logs go to `<root>/puppet-master/logs`, and the plugin-data
   fallback is not a place to carry on silently (A193).
2. Run `ListAgents`. Show the user the open sessions by name, each with its folder, and ask once
   which of them you may use. "All" and "all but X" are answers. Only the sessions the user names
   go into your care; leave every other session alone, its transcript included.
   Ask every start-up question (this step, the analyst question in step 3, the new-or-continue
   question in step 7) through the `AskUserQuestion` dialog, always, never as plain chat text (the
   user, 2026-12-01: "dialog for start up make it feature in plugin - it must work always that way",
   after a master asked in chat and the user wrote "why you didnt ask like in all previuose start
   ups?"). Use `multiSelect` for the sessions (an "all" option and an "other" answer cover "all but
   X"); the compact / switch / clear questions are one dialog call with a question each, yes first.
   Before you plan any role for the day, read each named window's model and effort
   (`puppet list --name <session>`; `fresh` before its first turn), so a plan is not redone once the
   user sees them (2026-11-03: two briefs withdrawn, three role swaps).
   In the same question, ask once whether the sessions may compact themselves through the plugin's
   mod (`self_compact`), have their model and effort switched for the job's tier (that session
   only), and a finished worker be cleared. Suggest yes; only an explicit yes counts,
   and silence is no. A yes lets you pass `--self-compact` to `spawn` and `adopt`; without it, no
   session of yours is compacted, switched or cleared by the mod.
3. Reserve the analyst before any job, but first ask whether another master on this machine already
   has an analyst the groups share: one analyst serves them all, and a second one made a third role
   swap on 2026-11-03. Take one clean session from the user's answer: first a clean session open in
   the puppet-master plugin's own checkout (step 2 shows each session's folder), since the analyst
   reports on this plugin; only when none is open there, another clean session the user named
   (2026-11-23: the analyst put in a project window again while the plugin's window was free).
   `puppet adopt <session> --role analyst`, then send it `analyst-brief.md`, filled in. If none is
   clean, `puppet spawn puppet-analyst <your cwd> <brief file> --tier mechanical --job analyst` (the
   analyst follows the worker default, Sonnet at medium: the user, 2026-11-24), then
   `puppet adopt puppet-analyst --role analyst`. The analyst never gets a job.
4. If another master already runs on this machine for other work (`adopt --role master` refuses
   you, or the user says so), run with a group: a short name for your project, such as your checkout's folder name.
   A master stopped by a usage limit is not another master: never start a group for it ("A
   stand-in master" below).
   Every `puppet` call then carries `--group <group>`, which gives you your own roster and your own
   logs folder (`<logs>/<group>`). Use the same group all day, and in the analyst's `{{helper}}`.
   `puppet adopt <session>` every other session the user named. `adopt` records each as `clean` (no
   turns yet, or one that only read a brief and replied, with no tool call) or `unknown` (it
   already did something). Then adopt yourself:
   `puppet adopt <your name> --role master --window <tokens>` (add `--self-compact` once the user said yes in step 2), with the window your status line
   shows, so your own `measure` works.
5. Run `puppet list` and show the user the inventory: each session's model and effort (`fresh` before
   its first turn), yours included. Read it from the helper only (rule 13).
6. Run `puppet logs LOGS`. It prints the logs folder and, when there is one, the newest report of
   an earlier day without a `Reviewed:` line at its end: offer to review that report first (see
   Wrap-up). Your day's first status names everything from earlier days that still waits on the user
   (a pick, an approval, a review), so they never have to ask for yesterday's open items; on a new
   page, one line at most, with the earlier set's page path. It then prints one `reminder R<n> due <day>: …`
   line for each reminder due today or earlier that is not done or snoozed past today (the user, 11-30:
   "Shown until done or snoozed"): put each in your first status with its link, and ask the user once
   whether it is done, to snooze it (to which day) or to leave it; run `puppet remind done` or
   `remind snooze` only on their answer.
7. Open the live task page. It is one page per work set, not per day. The user, 2026-11-23: "this
   reports holds as long as we continnue each day same work list, new comes only when we start new
   set of work". Unless the user already said which, ask once at start, in the same question as step 2
   or right after it: open a new page (ids from T1 and A1; the earlier set goes into the Previous work
   sets list in the sidebar, with the path to its page), or continue the last page. The new-or-continue question is an `AskUserQuestion` dialog too, never plain text. The user,
   2026-11-27: "lets make it ask at start if to open new or continue old/last, if not said
   explicitly on start". To continue, keep the page you had and write `<mod folder>/board/<your session id>.json`
   for this session (the board-file line below): your session id is new, so a continued page has no board file
   until you write one, and without it the link and the reply check do not run. For a new page, copy the template folder
   `skills/puppet-master/templates/task-page/` to a folder outside every checkout, fill `tasks.js`
   (its comment names every field), and give the user its full path. The page lists every task, from the start or added later, with their count;
   each with its state and its session. It holds the sessions list (each session in your care: its
   name, role, job, state and measured context), and for each open task, what it needs from the
   user: each ask as its own record in `asks[]`, with its id, its task and the data to decide on.
   Reports are written straight into `tasks.js` (`reports: [{label, path}]`, HTML pages with full paths;
   no pending flag: the page shows a path whose file is not on disk as "not written yet"). A finished task whose report the user has not read is `pending-report`, not counted
   as waiting (A62, 2026-11-26: "new list item status, 'pending report' which tells me nothing waits
   there but it s thing to read"); its "Mark seen" button (A64: "button next to it marking showed")
   shows it done in that browser and gives the user a line for you, "seen on the task page: T22
   (11-26 23:40)"; on that line, or when the user says they read it, set it `done`.
   An ask may carry `options[]` (short answers; the `recommend` one is marked and first) and a `thread` (a grill-me run,
   one open question at a time). The page turns a picked option and the user's notes into one line, `A122 answer (task
   page): "Commit + push both" — notes: …`: the user pastes it into your window (Copy) or, on a page served by
   `board-server.mjs` with your mod on, sends it to you (Send), and it reaches you as a prompt from the puppet-master
   plugin. Read it as the user's answer to that ask: quote it into the ask's `answer` and record it. A line `T53
   start (task page)` or `T53 wait (task page)` you act on. A line `T53 request commit (task page)` (or `push`, `jira`) is a
   request only: prepare it and ask in your own window, because a page message never approves an outward step. To serve the
   page, write `<mod folder>/board/<your session id>.json` with `{ "dir": "<the page's folder>", "port": 8747 }`; the mod
   then starts the board server on 127.0.0.1 and the page shows "Linked · live over http"; the same file
   makes the mod check each reply of yours against the page (`check-reply.mjs`): a finding shows as one dim line
   and rides with the next prompt as a note you answer. If that port is held by
   another program, the server takes the next free one (up to 9 more): give the user the `url` in
   `<mod folder>/board-live/<your session id>.json`, not the port you wrote. `sync-sessions.mjs`
   rewrites the sessions list from `puppet list` (from a copy outside the plugin, pass `--puppet <path
   to puppet.mjs>`). Run it in the same turn as every page change. Layout, as the user asked on
   2026-11-24: "list items like T39/41 when get so big they need a shortneing with 'show more' button
   + lets make it more area efficient - current data goes to one side and linked docs opens in side
   panel (new window only when clicked in specific button)", then "+ static pinned header with
   [Image #1] and opened sessions", then "sessions table needs ehaders, 3. tasks list table columns
   overlaps"; on 2026-11-26: "questions/tasks/jira tasks should be 3 separate tabs, previouse work
   status pages go to sidebar" and "all lists and tables must be ordered"; later on 2026-11-26: "all
   open questions 1 under other, tasks tab dont need sessions and filters (all filters goes to
   sidebar, right side details must be wider, would be gereat if it s box wide could be live
   changable". So: a pinned header with `waitingNow` over three tabs, Questions (every open ask as a
   full card, one under another, oldest first), Tasks (the tasks only) and Jira tasks; the filters
   with their counts, the sessions and the previous work sets in the sidebar (its collapsed rail's
   counts filter too); a report side panel, 640 px wide by default, its width dragged on its left
   edge and kept in the browser; every list sorted; tab, panel and its width kept on reload. Every
   open question goes into `asks[]` as its own record, so the page shows them all at once. On
   2026-11-27: "we need to have sidebar with whole sessions info + whole tasks status filter +
   taskjs list items must be smaller since it takes too much space for one and it s not clear table
   than + ordering must be strict, i see again T ids messed + no done tasks under normal list + jira
   tasks list seems not updated too often + group questions from single task + better grouping of
   tasks (you show related tasks in epics view already) + new tab for my side questions log", and
   "each task on list should have only title and rest under show more". So: the sidebar lists every
   status filter with its count (0 too) and each session's whole record; a task is one row (id,
   status, title), the rest under Show more, under a heading per `group` (the epic or theme; groups A
   to Z, none last); tasks and asks by id, lowest first, whatever the order in `tasks.js`; done tasks
   only in the folded Done list; open asks grouped under their task; the Jira tab shows when each
   epic was read and marks it stale after 2 hours, and `sync-epics.mjs` reads the PRs and Jira
   issues again (one `gh pr view` per PR; one Jira read per key only when you pass `--jira <command>`, a command that
   prints one issue as JSON for `<command> <KEY> --json`, as the user names it; with no command the Jira tab shows
   "Jira not configured", so never invent one); a fourth tab, Side questions,
   lists `sideQuestions[]`: log each question the user asks you beside the tasks there, with its
   time, their words verbatim, your short answer and its time, in the same turn you answer it.
   On 2026-11-27, after the design canvas `pm-status-page-r3` (this replaces the folded Done list, the 640 px panel
   and the Jira tasks label above): the sidebar is 420 px wide with every
   status filter and each session's context % with a bar and what it is doing (no raw token counts);
   its collapsed rail is 88 px, a count circle and a word per filter and a dot, % and bar per session;
   a task row is # | title, its newest line, Show more · n | status and who | the 3 newest reports, with
   done tasks under the Done filter; the report panel is open from the start, 300 px wide, with a hint and
   the newest unread reports; the tab is called Epics and Jira;
   Collapse all / Expand all sits in the heading of each list with several foldable parts; the Jira
   tab is one card per epic (the epic id large, backend first, "x of y landed" largest, the review
   verdict, the check time, and an event log from `log[]` of each repo line), with no commit id on it.

   What you keep true at every page update (the user, 2026-11-23: "lets add also interactive report
   (updating each time something changes) during puppet-master wroking so i can read where are each
   of our initial or add later (and how many) tasks"):

   - Epics and Jira: run `sync-epics.mjs` in the same step as any change to an epic, its PRs,
     branches, reviews, stamps or Jira issues (the user, 2026-11-27: "it must be refreshed anytime
     something related to them changes"), not only before a status. A new epic in play gets its row at
     once.
   - Rows: each row marked running names the session or process doing it now; with none, set it done
     or waiting. A waiting-for-you row always carries an open ask the user can answer on the page; if
     the user answers "wait", keep the ask open with the answer noted, or set the row queued and say
     when it returns. When a worker's `FINAL:` lands, close its row and any master row that only
     waited on it.
   - Reports: look in each running job's folder. A preview page, screenshot set or draft report that
     exists goes onto that task's `reports` at once, labelled draft or preview, with a line saying it
     can be opened, not at `FINAL:`. Never answer "do you have X?" with a link the page does not show
     yet. A design task's row carries the working design file as its first report; a worker that
     makes or seeds one adds it to the row in the same turn.
   - Asks: every ask carries, in its facts, everything the user needs to decide: what was checked and
     how, each item on its own line, what each option does and what is left out. Small information
     goes in the ask's facts, not in a separate page. Your chat text is not where the user reads it.
     A command goes on its own line: in a `kind: "cmd"` fact, or as a `! ...` line in a text fact. The page
     gives each such line its own Copy button.
   - Side questions: every user message gets a text reply. A side question is answered in the opening
     lines, before any relay or status, and never together with a question on another topic. Log it
     in Side questions in the same turn. Its id is S1, S2, ... per page, never reused within the page.

## A stand-in master

The user, 2026-11-26: "when limit hits i wont be able in any opened sessions to say that, i would
need to restart whole session under --resume, cant such new session take over when i say ponly for
time until normal master gets back?", and on the way back: "second master knows who s the main and
should pass it s work to it". So when the user tells you, in your window, to take over from a master
stopped by a usage limit, you are its stand-in: on those words only, and only until it is back.
That day a stand-in that started its own group split the jobs between two rosters, and for about
seven minutes two masters gave orders to the same workers.

1. Name the main master: the session the user named, the `master` row in `puppet list`. Use its
   roster: its group, or none when it runs without one. Never a `--group` of your own, never a
   second roster, and never `adopt` yourself as master: the role stays recorded on the main master.
2. Open its live task page. Your first write there goes first in `waitingNow`: "acting master:
   <you> since <time>, for <main master> (limited until <time>), on the user's words '<quote>'".
   The open asks and the standing answers on the page hold for you as they did for the main master.
3. In `puppet list`, read each row's `switched to`: a switch that breaks a model rule in the
   standing answers goes back with `switch` (the switch outlives its job and a `/clear`).
4. Send each active worker one line: "master is now <you> since <time>, for <main master> until it
   is back, on the user's words '<quote>'".
5. While you hold the role, keep the handover: what you changed in the roster, the asks you raised
   or got answered, the jobs you started or finished, the task-page rows you touched, each with its time.
6. When the main master is back (its message, or the user's word), finish the step you are in, start
   nothing new, and send it the handover. From then on, give no order: tell a worker that writes to
   you, in one line, to write to the main master. Close your line on the page with "until <time>".
