# Commands

Everything puppet-master adds to Claude Code. "You only" means it runs only when you type it.

## Commands and skills

| Command | Starts | What it does | Arguments |
| --- | --- | --- | --- |
| `/puppet-master:puppet-master` | you only | Hands jobs to your open sessions, and to background workers when none is free, one job each; compacts only between tasks; an analyst session proposes improvements at the end of the day | — |

## puppet-master

Type the command in the session you want as the master. It takes no arguments: it asks which open sessions it may use, then you say each job, its folder and whether it may commit. Say "wrap up" at the end of the day for the analyst's report. It needs Node.js 20 or newer and some setup of your own first; its options, the logs folder and `self_compact`, are listed under [Plugin options](#plugin-options). How-to: [Run background workers](../use/run-background-workers.md).

> /puppet-master:puppet-master

It reads these environment variables, all optional:

| Variable | What it sets |
| --- | --- |
| `PUPPET_CONTEXT_WINDOW` | Your sessions' context window, in tokens, when it is not 1,000,000 |
| `PUPPET_DAY_START_HOUR` | The hour a day starts in the analyst's logs, from `0` to `23`. Default `5` |
| `PUPPET_ROOT` | The root folder: the analyst's logs go to `<root>/puppet-master/logs`, ahead of the plugin option |
| `PUPPET_LOGS_DIR` | Optional: the logs folder itself, ahead of the root |
| `PUPPET_CLAUDE_BIN` | The full path of the `claude` executable. Without it, `claude` on your `PATH` is used; on Windows, `claude.exe` on the `PATH`, or the program an npm `claude.cmd` shim runs |
| `PUPPET_NODE_BIN` | The full path of the `node` executable that runs the task page's board server, when the app that runs Claude Code does not have `node` on its `PATH` (a Claude Code started from the Dock or the Start menu may not see the `PATH` your shell sets). Default `node` |
| `PUPPET_MOD_DIR` | The folder the master and the mod share, instead of `~/.claude/puppet-master/mod` |

To run a second master on the same machine, tell it to run with a group, such as your project's folder name. It then keeps its own list of sessions, its own logs folder and its own proposal ids.

## Plugin options

Set these in the plugin's options. `/config` lists them too.

| Option | What it sets |
| --- | --- |
| `puppet_root` | The root folder: the analyst's logs go to `<root>/puppet-master/logs`. Empty uses the plugin's data folder |
| `self_compact` | `ask` (the default): a window you open asks once at start whether the master may compact it and switch its model and effort, and does nothing without a yes. `on`: the master may do so in every session. `off`: never, whatever the master asks |

## Helper commands for the task page

Claude runs these to write the page's data file (`tasks.js`) instead of editing it by hand. The page is the folder `--board <dir>` names, else the one the mod's board file names.

| Command | What it does |
| --- | --- |
| `board ask --task T<n> --question <text>` | Adds an open ask to the task, with the next A-id from the page. Before it writes, it prints the task's earlier answers, warns when the task already has an open ask, and names similar answered asks and standing rules. It refuses the same question of the same task; `--again` asks it knowingly. Options: `--options a\|b`, `--facts <json>`, `--recommend <text>`, `--no-hurry` |
| `board answer A<n> --answer <text>` | Records the user's answer. Refused for an ask that is already answered |
| `board task new --title <text>` | Adds a task with the next T-id. Refused for a title the page already has |
| `board task set T<n> --status <s>` | Changes the named fields (`--title`, `--status`, `--who`, `--evidence`, `--blocked`, `--task-group`) and adds a line on top of the task's notes with `--sub <line>` |
| `board report T<n> --label <text> --path <path>` | Adds a report to the task. Refused for a path the task already lists |

## Helper commands for compacting, switching and clearing

Claude runs these for you. They work only on a session whose mod is on.

| Command | What it does |
| --- | --- |
| `compact <session> <focus>` | The session's own mod compacts it when it is idle, keeping what the focus names |
| `switch <session> --tier creative\|mechanical` | The session's own mod sends its requests on the tier's model and effort, that session only, from its next request on. `--model <m> --effort <e>` names them instead; `--reset` goes back to the model it started with. Its status line keeps the starting model; the mod's own line under the prompt names the switch. A busy session is refused and keeps its model and effort; the refusal says to run the same switch again once `list --name <session>` shows it idle |
| `clear <worker>` | The mod clears a worker whose job is finished, then Claude keeps it as a clean session. Refused for the master, the analyst and a session with an open job |
| `spawn … --board <dir>` | Names the task page's folder. Without it the page is the one the mod's board file names. `spawn` refuses a worker's brief that lacks one of the page's `standing[]` rules (tasks.js) |
| `spawn … --self-compact`, `adopt … --self-compact` | Switch a worker's or a window's mod on. Claude passes it only after you said yes |
