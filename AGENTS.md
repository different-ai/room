# Set up Room on a Mac

When someone asks you to set up Room, finish with a working local config
and a measured plan. Default to **100 GB free** unless they gave a target.
Use folder metadata, not file contents. No need to ask them to pick folders
or install a cloud account.

## First run

1. **Find the checkout.** Reuse this repo if you're in it. Otherwise check
   `~/room` and `command -v room`. For a new install, clone with
   `git clone --branch config https://github.com/different-ai/room.git ~/room`.
   Never overwrite an existing directory or switch a user's branch. Run the
   commands below from the Room checkout.
2. **Check prerequisites.** Use macOS and Node.js 24.2 or newer (`node -v`).
   Prefer an existing compatible runtime. The plan needs no packages. Review
   the active config before executing it: `room.local.ts` takes precedence
   over `room.run.ts`. Both are executable TypeScript.
3. **Configure once.** If `room.local.ts` exists, `room.run.ts` has user
   edits, or `~/Library/LaunchAgents/local.room.monitor.plist` exists, preserve
   the setup and go to step 4. Otherwise run `node cli.ts init`, or
   `node cli.ts init --keep-free "75 GB"` with the person's requested target.
   This creates a Git-ignored, monitor-only `room.local.ts` for folders present
   on this Mac. On this new config only, adapt budgets to explicit preferences.
   Use `yield* mac.budget("Builds", { path: "~/Builds", limit: "20 GB" });`
   inside `Room.run` for another existing, non-overlapping folder. No
   `mac.archive` in first-run setup.
4. **Measure.** Run `node cli.ts plan --json`. Read the disk row's `free`,
   `target` and `shortfall` in decimal bytes. Budget rows show `used`, `limit`,
   `over` and `count`. A budget is an alert, not recoverable space. If a scan
   fails, use `node cli.ts audit --json` for per-folder diagnostics and report
   unknowns. Don't escalate permissions or request full disk access.
5. **Make the dashboard available.** Use `pnpm install --frozen-lockfile --ignore-scripts`
   in the checkout. If only npm is available, `npx --yes pnpm@10 install --frozen-lockfile --ignore-scripts`
   also works. If offline, keep the working text plan and say what is missing.
   If there's no existing `room` command or file at `~/.local/bin/room`, link
   the executable with `mkdir -p "$HOME/.local/bin"` then
   `ln -s "$PWD/cli.ts" "$HOME/.local/bin/room"`. Don't edit shell profiles.
6. **Hand off.** Report free / goal / shortfall, the monitored folders and
   any limits exceeded. Give the config location and one command to open the
   dashboard in Terminal: `room tui` if the link resolves here, otherwise
   `node "/absolute/path/to/room/cli.ts" tui` with the real path. For an
   existing service, report its actual mode from `node cli.ts status --json`.

## Boundaries

- Setup ends at the plan. Never start, stop or reconfigure a service, change
  pins, upload, move, restore or delete files as part of setup. Don't commit
  personal rules, scan output, history or paths.
- For a later request to find more space, use `node cli.ts audit --json`.
  Draft additional rules separately in `examples/proposed.run.ts` (pick a
  new name if occupied). Show the estimate and ask before activation.
  Don't count overlapping folders or APFS shared blocks twice.
- Only direct `.mov` / `.mp4` files older than 30 days in `~/Downloads` →
  `iCloud Drive/Room/Downloads` are supported for live archiving. See
  [the archive example](README.md#how-the-rules-work) and confirm the exact
  rule and mode with the person first. A running service reloads its config.

For development, run `pnpm check` on macOS. Use a temporary checkout and
isolated home for setup tests, never a personal Downloads folder.
