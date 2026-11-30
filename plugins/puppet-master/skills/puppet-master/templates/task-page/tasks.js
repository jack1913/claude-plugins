// The master edits this file on every change; index.html reads it again every 90 s without a page reload.
// The page sorts every list itself (the order is named on the page), so the order in this file does not matter:
// tasks by group (A to Z, no group last), then by id, lowest first; asks by task, then by id; side questions newest first.
// Every time in this file is the local time of the machine the master runs on; a time is never UTC unless it says Z.
// The data shape (all fields are plain strings unless noted):
//   workSet     one line naming the work set. At start the master asks once, unless the user said which: a new page (ids
//               from T1 and A1; the earlier set goes into `previous`) or the last page continued (same ids, `days` grows)
//   days        array of the days this set has run, "YYYY-MM-DD"
//   updated     "YYYY-MM-DD HH:MM" (sync-sessions.mjs rewrites it)
//   waitingNow  one line under the header, on every tab: what waits for the user now, or a note such as a stand-in
//               master's; start it with "Nothing waits" when nothing does. The counts come from asks and tasks.
//   standing    array of the user's standing rules, one line each, in the user's words.
//               `puppet spawn` reads this list (the page named by --board, else the one in the mod's
//               board file) and refuses a worker brief that lacks the "Standing rules from the user:" line or any
//               rule of it, word for word (whitespace and case aside): paste the list unchanged into
//               {{standing_rules}}. The page does not show it. The rules below are the ones seeded for the
//               2026-11-30 day; edit the list at the start of a work set, and add a line when the user gives a rule
//   asks        array of the asks (questions and actions for the user), each its own record; shown in the Questions tab
//               grouped by their task, open ones in full, answered ones folded:
//               { id, task, state, asked, question, options, facts, recommend, noHurry, answer, answered, movedFrom, thread, of }
//     id        "A1", "A2", ... never reused within the work set
//     task      the id of the task it belongs to; an open ask keeps its task in Open, also while the task is done
//     state     open | answered
//     asked     "MM-DD HH:MM" when it was asked
//     question  the question, one line
//     options   optional array of short answer strings, shown as option buttons under the ask; the one that equals `recommend`
//               (or that `recommend` starts with) is marked "recommended" and listed first. An ask with no options gets
//               the notes box and Copy only. A picked option and the notes become one line for the master:
//               A122 answer (task page): "Commit + push both" — notes: ...
//               (Send, on a page the board server serves, delivers the same line; see board-server.mjs)
//     thread    optional: a grill-me run, e.g. "G1": asks with the same thread open one at a time in the right panel (Grill me),
//               the lowest open id first, the answered ones as its history; write the next question as the next ask
//     of        optional, with thread: how many questions the run is expected to have, as text ("~5"), for "question 2 of ~5"
//     facts     array of { label, text, kind, path }: the data to decide on; kind: text | quote | link
//               (a link opens path, an absolute path or URL, in the side panel)
//     recommend the recommended answer
//     noHurry   true when the user said it can wait; it still counts as open
//     answer    the user's answer, quoted; answered "MM-DD HH:MM" when it came
//     movedFrom optional: the task it was asked in first
//   epics       array, one row per epic (the Jira tasks tab, by epic id; empty: "no rows recorded"):
//               { epic, what, status, stamps, repos }
//     epic · what       "EPIC-####" and its title, from the epic's epic.md
//     status · stamps   from epic.md: its status, and "dev_review <date> · agentic <state>"
//     repos     array, one per repo and PR (backend before frontend):
//               { repo, pr, url, prState, check, tasks, review, jira, last }
//       repo · pr · url "backend", "#197", the PR's URL (optional; prUrl is read the same): the Jira tab links the PR to it,
//                 in a new tab, and a task's title or lines link "#197" when one PR on the board has that number
//       prState   "draft | ready · mergeable, clean | unstable | conflicting" (gh pr view)
//       check     optional: a failing check, "check <name>: failure"
//       tasks     "7 of 7 landed" (the boxes of the epic's tasks.md on its branch)
//       review    { verdict, note }: the newest review verdict (fixed-clean, undecided, blocked, ...) and one line
//       jira      { key, status, category, type, assignee, url }: the Jira issue and its board status; url (optional)
//                 links the key on the Jira tab and wherever a task's title or lines name it;
//                 category is Jira's status category: new | indeterminate | done (it sets the colour)
//       last      "HH:MM · what": the newest change (branch tip, PR event or board line)
//       log       optional: up to 4 event lines for the Jira card, newest first, each "MM-DD HH:MM · what" (or { at, text }):
//                 PR events and board lines, no commit ids (the page drops any it finds). Without it the card shows `last`
//                 as its one line. The master writes it where it writes `last`; sync-epics.mjs could add the PR events
//                 (merged, review requested, checks) from `gh pr view --json timelineItems`.
//       asOf      optional: "MM-DD HH:MM" this line was last read (sync-epics.mjs writes it); the tab shows each epic's
//                 read time and its age, and marks it stale after 2 hours
//               An older flat row { epic, repo, what, status, stamps, tasks, pr, collector, next } still shows,
//               as one repo line (next as the last change).
//   epicsAsOf   when each source was read: { "origin": "21:35", "gh": "21:35", "Jira": "22:59" }
//               (a plain string is shown as it is); sync-epics.mjs rewrites "gh" and "Jira"; "Jira" reads
//               "not configured" when sync-epics.mjs ran without --jira (the Jira tab then says "Jira not configured")
//   sessions    array of { name, state, model, job, context } (sync-sessions.mjs rewrites it from `puppet list`)
//   sessionsAsOf "HH:MM" the list was read (sync-sessions.mjs rewrites it)
//   written     { "<report path>": true | false }: whether each report's file is on disk. Never edited by hand: the board
//               server adds it to every tasks.js it serves (read from the disk each time), and sync-sessions.mjs writes
//               it for a page opened as a file. A path that is not in it is shown as a link
//   previous    array of { label, days, tasks, open, path }: earlier work sets, linked from the sidebar, newest first;
//               open: what was left open there, path: its master page (absolute path)
//   sideQuestions array of the user's side questions to the master (asked beside the tasks, not an ask of a task);
//               the Side questions tab, the newest first: { id, asked, question, answer, answered }
//     id        "S1", "S2", ... never reused within the work set
//     asked     "MM-DD HH:MM" when the user asked it; question: the user's words, verbatim
//     answer    the master's short answer; answered "MM-DD HH:MM" when it was given
//   tasks       array of
//               { id, day, origin, group, title, status, blocked, who, evidence, reports, sub }
//     id        "T1", "T2", ... never reused within the work set
//     day       when it was asked, "MM-DD HH:MM" in the machine's local time; "MM-DD" alone in older rows;
//               the page shows it under the task id
//     origin    initial (asked when this work set started) | added (asked later)
//     group     optional: the epic (its id, as in epics[]) or theme the task belongs to ("CI", "status page"); the Tasks tab
//               shows a heading per group, A to Z, and the tasks without one last; the Jira tab lists an epic's tasks by it
//     title     one line; the task's row shows its id, status and title only, the rest opens under Show more
//     status    running | waiting-you | queued | open | pending-report | blocked | done
//               read loosely: "pending report" is pending-report; any other word gets its own filter in the sidebar.
//               Done tasks are not in the Open list (the Done filter lists them).
//               pending-report: finished, with a report the user has not read yet; not counted as waiting.
//               The page's "Mark seen" button shows it as done in that browser and gives the user a line for
//               the master ("seen on the task page: T22 (11-26 23:40)"); on that line, set the status to done.
//     blocked   optional: what it is blocked on (shown as a Blocked pill on a task that is not done)
//     who       the session or person that holds it; "name (what it does)" shows the brackets under the name
//     evidence  where the result is, or "-"
//     reports   optional array of { label, path }: HTML pages, absolute paths or URLs (a "#anchor" is
//               allowed), the oldest first (append a new one). There is no pending flag: the file decides. A path
//               whose file is not on disk shows muted as "not written yet", with no link (see `written`)
//     sub       optional array of short lines, the newest first (add a new line on top): decisions, results, and
//               each ask's line ("A57 ASKED 11-26: ...", "A57 ANSWERED 11-26: “...” — ...")
window.DASH = {
  workSet: "",
  days: [],
  updated: "",
  waitingNow: "Nothing waits for you right now.",
  standing: [
    "Never create or name a D: temp plans folder or link.",
    "No action on any frontend branch or PR.",
    "Linked questions are one task, one at a time.",
    "Pushes and merges only at the end of the day, on the user's word.",
    "TEMP stays."
  ],
  asks: [],
  epicsAsOf: {},
  epics: [],
  sessionsAsOf: "",
  written: {},
  sessions: [],
  previous: [],
  sideQuestions: [],
  tasks: []
};
