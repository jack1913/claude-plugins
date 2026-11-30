# Setup prerequisites (the user's, never written by you)

Read this when a setting, the mod's needs, a `PUPPET_*` variable or a Windows `claude` launch problem comes up. Never write the user's settings yourself.

- `worktree.bgIsolation: "none"` in the user's own `settings.json`, or a background worker cannot
  edit files without a worktree.
- A worker's cwd must be a folder the user has trusted (they ran `claude` there once).
- `crossSessionInbound: accept` only if a session runs in a mode that holds messages.
- The root is `PUPPET_ROOT`, or the plugin option `puppet_root` asked when the plugin is enabled; the
  logs are `<root>/puppet-master/logs`. With neither, the logs go to the plugin's data folder.
  `PUPPET_LOGS_DIR`, or `--logs <dir>` on a command, names the logs folder itself and overrides both, for a copy
  installed by hand.
- To run more than one master on one machine, each runs with its own `--group` (On start, step
  4): one roster holds one master and one analyst. The checkout lock sees only its own group's
  roster, so never send a job into a checkout another group works in; ask the user which group
  owns it.
- The mod (`compact`, `clear`) needs Claude Code 2.1.287 or newer, and a window opened before the plugin
  was installed or updated needs `/reload-plugins`. It does not load under `--safe-mode`, `--bare` or
  `"disableAllHooks": true`. The plugin option `self_compact` is `ask` by default: an interactive window
  asks once at start and does nothing without a yes; `on` and `off` skip the question, and `off` also
  overrides your `--self-compact`. The helper and the mod meet in `PUPPET_MOD_DIR`, else
  `<config dir>/puppet-master/mod`.
- A user whose status line should show a switch, not the launch model, can add an optional snippet
  to their own status line script; the manual page `docs/manual/use/show-a-switch-in-your-status-line.md`
  of this plugin has it. Their script changes only when they ask for it.
- After the plugin is installed or updated, a window that was already running keeps the skill text it
  loaded, yours included: tell the user to run `/reload-plugins` in it at a task boundary. Typing
  `/puppet-master:puppet-master` again does not refresh it (2026-11-12: it served the old `SKILL.md`
  until `/reload-plugins` ran).
- The helper and the mod run `claude` without a shell. They use `PUPPET_CLAUDE_BIN` first; on Windows then
  `claude.exe` on the `PATH`, then the program an npm `claude.cmd` shim runs (read out of the shim); elsewhere
  `claude`. A shim that names no program is refused: set `PUPPET_CLAUDE_BIN` to its full path.
- Typing a `claude -p ... "/compact <focus>"` yourself from Git Bash needs `MSYS_NO_PATHCONV=1`, or
  the `/compact` argument is rewritten into a Windows path and runs as an ordinary turn with no
  compaction. `cycle` runs no shell, so it is immune.
- The CLI behaviour the helper relies on (`--bg`, `agents --json`, `stop`, `rm`, `-p --resume`) was
  verified on Claude Code 2.1.310; `--bg`, `agents --json`, `stop` and `rm` again on 2.1.312. If a
  call fails on another version, report the helper's message to the user; don't work around it.
