# Set up Room on a Mac

When someone asks you to set up Room, finish with a working local config
and a measured plan. Default to **100 GB free** unless they gave a target.
Use folder metadata, not file contents. No need to ask them to pick folders
or install a cloud account.

## First run

1. **Find the checkout.** Reuse this repo if you're in it. Otherwise check
   `~/room` and `command -v room`. For a new install, clone with
   `git clone --branch main https://github.com/different-ai/room.git ~/room`.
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
   If the target is out of reach, follow **Find more space** below. On first
   setup, include the findings in the plan; don't activate any archive rule.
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

## Find more space

1. Read `node cli.ts audit --json` and `node cli.ts actions --json`. Report the measured gap including reservations,
   live mode, eligible count, quota, conflicts and next age threshold. A forecast
   is not a transfer. When the queue is empty, look beyond Downloads.
2. Use `node cli.ts discover --json` for a foreground metadata scan. If a
   `recovery.local.ts` exists, inspect it and its imports before using
   `node cli.ts discover --with-review --json` instead. This shares one quota
   and overlap check across existing batches and new groups. If Python,
   `lsof` or access is unavailable, report the missing coverage.
3. Check `budgets[].growth` for net change, duration and how often each
   folder grew. Trace repeated growth to the narrowest source, including
   generated test caches, exports, builds and app-managed downloads outside
   the six discovery folders. Use only local metadata. A single measurement
   cannot establish a trend. Never count a budget, guest VM space, previous
   transfers, unknown or shared APFS bytes as recoverable.
4. Separate recurring rules from one-time opportunities. For each growing
   or over-budget folder propose a specific `onOver` response. Give the
   selector, age, trigger, exclusions, destination or owning app, verification,
   restore procedure and conditional private bytes. Protect pinned, open,
   recent, linked, conflicting and cloud-only items, whole projects and
   working copies. Show the live ceiling, separate review forecast and
   residual gap. Identify which actions need code or approval.
5. When asked to draft rules, create a fresh `examples/proposed.run.ts` or
   `examples/proposed-2.run.ts`, etc. Never overwrite a proposal. Preserve the
   live policy in a separate `Room.run` export. Put manual selections in a
   named `recovery` object satisfying `Recovery` from `../recovery.ts`. Use
   `keepFree: policy.keepFree`, `cloudReserve: "10 GB"` and explicit `steps`.
   Include previous selections once. End with
   `if (import.meta.main) reviewRecovery(recovery);` and check the draft with
   `node examples/proposed.run.ts --json` using its actual filename.
   Unsupported operations stay recommendations. Don't import the draft
   into either local config or change the service.

## Boundaries

- Setup ends at the plan. Never start, stop or reconfigure a service, change
  pins, upload, move, restore or delete files as part of setup. Don't commit
  personal rules, scan output, history or paths.
- Show the estimate and ask before activation.
- For video rules, only direct `.mov` / `.mp4` videos older than 30 days qualify. Downloads
  uses `mac.archive`. Desktop and Movies use a budget with `onOver` and a
  matching iCloud Drive/Room subfolder. Draft new budget archives with
  `mode:"review"`. Use `kind:"review"` for app-managed resources. See
  [folder actions](README.md#folder-actions) and confirm the exact rule
  and mode before enabling it. A running service reloads its config.
- Inspect any existing `management.local.json` separately. Start new cleanup,
  ZIP and project rules in `review` only. See [fixed scopes and age floors](README.md#automatic-cleanup-and-project-archives).
  Use `node cli.ts maintenance --json` for cleanup estimates. Deletion is
  permanent. A recovery proposal, overage or idle service is not approval.
  Keep the local management file and project receipts private.

For development, run `pnpm check` on macOS. Use a temporary checkout and
isolated home for setup tests, never a personal Downloads folder.
