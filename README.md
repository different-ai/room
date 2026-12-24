# Room

**Keep space free on macOS.** Set a target, review what Room can recover,
and let it run the rules you approve. Room checks free space between items
and stops at the target. When nothing qualifies, the dashboard shows why.


## Quick start

**Paste this into your agent CLI to get started:**

```text
Set up https://github.com/different-ai/room/tree/main on my Mac.
Follow AGENTS.md. Aim to keep 100 GB free. Find what keeps growing
and tailor the folder budgets to this Mac. Show me a read-only plan
with recurring rules, one-time options and any remaining gap.
Ask before moving files, cleaning up or starting a background service.
```

Change `100 GB` to your target. Your agent follows [the setup guide](AGENTS.md),
creates a private `room.local.ts` for folders you have, and shows your first
plan. Setup doesn't move files, require iCloud, or start a login service.
Already cloned? `node cli.ts setup --copy` copies the same prompt.

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/make-room.png">
  <img src="docs/make-room.gif" alt="Room's terminal dashboard showing folder budgets, the 100 GB goal and an active iCloud transfer">
</picture>

In this run, **10.86 GB** was free. Moving all eligible videos could add
**3.72 GB**, leaving **85.42 GB** still to find. The animation shows an
opt-in transfer. [Screenshot](docs/make-room.png) · [Live transfer GIF](docs/make-room.gif)

### Set it up yourself

On macOS with Node.js 24.2+ and pnpm:

```sh
git clone --branch main https://github.com/different-ai/room.git ~/room
cd ~/room
node cli.ts init
node cli.ts plan
pnpm install --frozen-lockfile --ignore-scripts
node cli.ts tui
```

The first plan only needs Node. For a different target, use
`node cli.ts init --keep-free "75 GB"` instead of `init` above.
`init` creates a Git-ignored `room.local.ts` once, with monitoring rules for
existing folders. Edit it to change the target, paths, and budgets. The CLI
uses [room.run.ts](room.run.ts) when there is no local config.
Run `node cli.ts config` to see the active source. In the commands below,
`room` is shorthand for `node cli.ts` from the checkout.

## Room Studio

![Example Mac showing a recording being copied to iCloud in Room Studio](docs/room-studio.png)

**[Watch the 17-second example](docs/room-studio.mp4)** · Room checks the rules,
copies a recording, verifies the upload, then measures free space again. The example
stops at 100 GB even though two folders are still over budget. It uses fictional
data and never starts a transfer.

On Apple silicon with macOS 15+, Xcode Command Line Tools and
[Blood 0.0.22](https://github.com/anomalyco/blood/releases/tag/v0.0.22) on your PATH:

```sh
sh studio/build.sh        # from the checkout; first build fetches pinned UI packages
node cli.ts studio demo   # only the example, safe to present
node cli.ts studio        # this Mac, with a Play demo button
```

The native Blood / Metal view is read-only. It uses the service's last matching
folder measurements, the current disk reading and Room's local journal. It never
walks the disk. Without service readings, folder sizes are unknown. Map area
approximates each measured folder's share of tracked usage, not the whole disk.
Small folders may only appear in the list. Height emphasizes budget pressure;
orange means over budget, not safe to delete. The goal includes active reservations.

- Select a region or folder to inspect its rule. Use ↑ / ↓ to move, **M** to
  flatten the map, and hover the chart for hourly readings and completed actions.
  Missing hours stay blank. Action sizes are not net changes in free space.
- **Space** plays or pauses, **R** restarts the example and **Esc** returns to
  live readings from the in-app demo. Click the bottom strip to seek during playback.
- For approvals, use `room tui` → **a**. For longer history, use **6** in the TUI.

## How the rules work

For example: when space runs low, move unpinned videos older than 30 days
from Downloads to iCloud Drive. Stop when the disk reaches the target or
there are no eligible videos left.

<p align="center">
  <img src="docs/room-config.gif" width="520" alt="The keepFree setting expands into the TypeScript rule for archiving old Downloads videos to iCloud Drive">
</p>

This example adds an archive rule to a folder budget. To try it, add the
`Apple` import, destination and archive declaration to your local file,
then run `room plan --downloads --all` to preview the candidates.

```ts
import { Apple, Local, Room } from "./policy.ts";

export default Room.run("MacBook", function* () {
  const mac = yield* Local.Disk("Internal", { keepFree: "100 GB" });
  const backup = yield* Apple.iCloud("Backup", { folder: "Room/Downloads" });

  yield* mac.archive("Old videos", {
    from: Local.files(["~/Downloads"], ["*.mov", "*.mp4"]),
    to: backup,
    after: "30d",
    skip: file => file.pinned,
  });

  yield* mac.budget("Exports", {
    path: "~/Movies/Exports",
    limit: "50 GB",
  });
});
```

`yield*` registers each resource and returns its reference. `mac.archive` uses
the disk's free-space target and the `backup` declared above. On a new
installation, transfers require a separate [manual approval](#move-a-small-batch-to-icloud-drive)
or [automatic mode](#background-checks-on-macos).

`keepFree` is a continuing free-space target. Other apps can consume space at
any time. Room rechecks after each file, stops at the target, and reports any
remaining shortfall if eligible files run out. `mac.budget` measures named folder
budgets independently. A limit alone never authorizes a move or deletion.

### Folder actions

Give a budget an `onOver` response to tell Room what to do when usage
exceeds the limit. Without one, the folder just shows an alert. Tab **2**
explains each response. `room actions` previews them without moving files.

```ts
yield* mac.budget("Desktop", {
  path: "~/Desktop", limit: "15 GB",
  onOver: {
    kind: "archive", mode: "review",
    files: ["*.mov"], after: "30d", minimum: "50 MB",
  },
});

yield* mac.budget("Media cache", {
  path: "~/Library/Caches/Media", limit: "10 GB",
  onOver: {
    kind: "review", label: "App settings",
    detail: "Check offline downloads before changing retention in the app.",
  },
});
```

The first example measures the current overage and selects oldest eligible
videos until the estimated private bytes cover it. `room actions --list Desktop`
shows the candidate names before quota checks. `room actions --json` reports
each preview independently; don't sum overlapping review and archive forecasts.
The second is guidance only. An optional `batch` can point to a private
`room recovery --list` selection. Review actions never run shell commands.

Only change `mode` to `"automatic"` after reviewing and approving the rule.
In `--until-target` mode Room checks Downloads first, then each enabled budget
in declaration order. It remeasures the folder and free space between files,
stopping that route when the folder is within budget or the disk target is met.
Budget transfers keep 10 GB of iCloud quota in reserve. Each source can have
one archive budget. Supported sources are direct MOV and MP4 files in
`~/Desktop` or `~/Movies`, older than 30 days or a stricter age you set.
The corresponding destination is `iCloud Drive/Room/Desktop` or
`iCloud Drive/Room/Movies`. Room skips iCloud-managed sources, checks pins
and conflicts, verifies uploads and records the source folder for restore.
Daily and manual Downloads batches do not include budget routes.

## Automatic cleanup and project archives

The optional, Git-ignored `management.local.json` defines fixed-scope rules.
Create it beside `room.local.ts` with only the jobs you want to consider.
This example starts in review mode. Replace the sample Git checkout for test
profiles or omit `browser`. These rules require macOS Python 3.9+ at
`/usr/bin/python3`; archives also need Swift, APFS and signed-in iCloud Drive.

```json
{
  "temp": {"mode":"review","hours":72,"batch":16},
  "browser": {"mode":"review","hours":48,"repo":"~/my-repo","batch":8},
  "whisper": {"mode":"review","hours":720},
  "diffusion": {"mode":"review","hours":720},
  "zips": {"mode":"review","hours":720},
  "ableton": {"mode":"review","hours":720,"batch":1},
  "cap": {"mode":"review","hours":720,"batch":1}
}
```

1. Preview cleanup with `room maintenance --json`. The totals are candidates
   before model verification. `room audit --json` shows the enabled archive
   queue by source. A private `room recovery` plan can cover a broader selection.
2. Open `room tui`, press **a**, select a rule and read its scope. **Enter**
   then **y** switches between review and automatic. **Esc** cancels.
   The service reads changes on the next check. `hours` may be increased
   above the minimums shown. `batch` caps items per check (1–200).
3. `room start --until-target` enables the login service. An existing target
   service already reads this file. It checks approved cleanup first, then
   Downloads videos, over-budget video routes, ZIPs, Ableton and Cap. One
   long upload can span several scheduled checks. `room pause 2h` pauses
   between items. Change a rule back to review to disable it.

**Cleanup is permanent.** Activity shows the last nonempty cleanup by rule.
Room skips open, linked, protected or unverifiable items and rechecks identities
before removal. Measured free space can also change because of other apps.

| Rule | Exact scope |
| --- | --- |
| `temp` | Direct job directories in the macOS user temp folder's `opencode` directory. Require more than 72 hours since the newest nested change or file access. Only empty directories, Finder metadata and `.tmp`, `.cache`, `.log`, `.pyc`, `.o`, `.pcm`, `.tsbuildinfo`, `.profraw` scratch files qualify. Worktrees and unknown contents are skipped. |
| `browser` | Only `Default/Cache`, `Default/Code Cache`, `optimization_guide_model_store` and `component_crx_cache` in closed, untracked `evals/results/.surfaces/<pid>/*/chrome-profile` test profiles in registered worktrees. |
| `whisper`, `diffusion` | Only the small, small.en and tiny.en Whisper weights and the two built-in DiffusionBee SD 1.5 weight sets. Check download availability, size and SHA-256 before removal. Re-download in the app when needed. |
| `zips` | Direct Downloads ZIPs with at least 50 MB private storage → `iCloud Drive/Room/ZIPs`. |
| `ableton`, `cap` | Complete dated Temp Projects in `~/Music/Ableton/Live Recordings` and `.cap` directories in `~/Library/Application Support/so.cap.desktop/recordings`, at least 50 MB private, while the app is closed → `iCloud Drive/Room/Ableton` or `Room/Cap`. |

Additional routes keep 10 GB free in iCloud. Room checks local Live sets
under `~/Music/Ableton` for recording references and screens Cap metadata
for external paths. If other projects elsewhere rely on a recording, pin the
project directory with `room pin "<path>"`. Each project is packaged intact,
test-extracted and compared by file and resource-fork hashes before upload.
Only after the upload and eviction are verified does Room recheck the
original and retire it. `room restore <id>` checks the receipt, restores
the complete directory at its original path and pins it. Keep the local
Room state and receipts. On interruption, check Activity, the original and
`~/Library/Application Support/Room/staging` before retrying.

## Live terminal dashboard

Run `room tui` in Terminal. The dashboard uses OpenTUI with a local macOS Bun runtime.
The service and text commands use Node 24.2+. In a chat code block or when
input or output is piped, `room tui` prints a single overview snapshot
and exits. Run it in macOS Terminal for keyboard controls and live updates.

| Key | View |
| --- | --- |
| `1` | Free-space goal, archive queue, blockers, automatic overages and app-managed storage. |
| `a` | Manage configured cleanup and package rules from Overview or Review. |
| `2` | Rule coverage, remaining iCloud capacity and folders that can only be scanned in the foreground. |
| `3` | Recent cleanups, transfer events and move IDs. The history list omits filenames. |
| `4` | The active TypeScript config. |
| `5` | Review the last measured recovery plan, or [the sample proposal](examples/next.run.ts) if none is configured. |
| `6` | Timeline: compare free space with completed actions. `h` / `d` / `w` / `m` select 1 hour, 24 hours, 7 days or 30 days. |

The grid shows progress toward your free-space target, including job reservations.
Green squares are free space, amber arrows show what the rule could free, and
gray squares show the rest. Only a new disk reading advances the free count.
Archived bytes measure files off disk, not the net change in free space. “No eligible videos” means the
Downloads rule has nothing to move. The idle view counts recent videos, non-local files and other exclusions,
and shows when the next video reaches the age threshold. Opening it can reset
that date. Activity lists unresolved transfers even outside the recent log.
A name conflict on an unfinished transfer is one review item, not two.
The archive and folder checks run independently, so large folders don't delay
the iCloud result. Budget alerts never authorize cleanup.

Use Tab or left/right to switch views, up/down to scroll, `r` to refresh and
`q` to quit. The dashboard watches transfer events and checks free space every second.
The dashboard opens with the last saved measurements, watches Downloads for
video changes and refreshes in the background. It checks the archive every
five minutes. It can reuse a background folder measurement for up to 15
minutes while the next scan runs. Background size checks get 45 seconds per
folder and two minutes total. A timed-out folder shows its last measurement
with a `Last:` label, or `Timed out` if none exists. Press `r` for a fresh scan.

Review opens with the last scan and its timestamp. If it's missing or over
five minutes old, Room refreshes in the background while you use the dashboard.
The first private scan shows folder readings until estimates arrive. A full
scan can take a minute. `room recovery` also saves a display summary without
candidate paths. Room never uses that summary to choose files to move.

The transfer strip stays visible across all six tabs as you scroll. During
a transfer it shows the filename, size, stage, verified bytes and measured
change in free space. The wave travels from the source to
the destination folder in iCloud; it shows direction, not upload percentage.
Only verified, evicted files advance the count. When idle, the interactive
view labels the last completed file and time. The dashboard snapshot omits filenames. Set
`ROOM_REDUCE_MOTION=1` to keep the indicator still.

For faster inventory and transfers, run `node native.ts` in the checkout once.
This builds the Swift helper locally. Room falls back to the Swift interpreter
if the source changes; rerun the build to use the new native binary.

`node native.ts --launcher` builds `.room-build/room` on macOS after the
dashboard dependencies are installed. This optional launcher reads live disk
space and the last monitor check before starting the interactive dashboard.
The first frame uses a live free-space reading. The launcher delegates
all other commands to the same CLI. Rebuild it if you move the checkout,
change Node installations or update the bundled Bun runtime.

### Read the storage timeline

Press **6** in `room tui`. The mint line shows measured free space. The
amber line is the current target including reservations. The strip below
the chart marks completed actions at the same times. Press **p** to step
back through actions, **n** to step forward and **0** to see all sources.
The cursor points to the last action in the selected interval and shows
the nearest reading within five minutes, if there is one.

The headline compares the first reading in view to now. The list groups
work by source and shows the latest time for each group. Archive sizes are
verified offloads, cleanup sizes are private bytes removed and restores
bring files back. Other apps and system caches can change free space at
the same time. Adding action sizes won't give the net change.

Room records free space at service checks, during recovery and once a
minute while the dashboard is open. The chart fits the available history
within the selected range and breaks the line across gaps over 11 minutes.
The last 30 days of readings come from local `space-YYYY-MM-DD.jsonl` files
under `~/Library/Application Support/Room`. These omit filenames and paths.
Earlier completed transfers can appear from the journal even where there
are no disk readings. Timeline does not affect cleanup or archive decisions.

Use `room timeline` for an hourly snapshot or `room timeline d --json` for
the last 24 hours of readings and actions. `w` and `m` also work.

### Find new opportunities

`room discover` checks direct files in Downloads, Desktop, Movies, Documents,
Music and Pictures. It groups older files by extension and excludes patterns
already covered by the live rule. It checks age (over 30 days), open handles,
pins, conflicts and private APFS storage (at least 1 MB per file), and leaves
10 GB free in iCloud. It runs in the foreground and never queues a transfer.
The groups are leads for review: metadata can't prove a file has no references.

If you have a trusted `recovery.local.ts`, use `room discover --with-review`
to scan existing batches first and find additional groups under the same
quota. Existing file patterns keep their stricter exclusions. Use `--json`
for all groups. Don't add separate forecasts together. Uncredited sizes are
allocations with no confirmed private bytes. A snapshot can retain blocks
even if a local copy is removed. If snapshots change during a scan, retry it.

The background service keeps up to seven days of hourly budget readings
locally, keyed by a hash of each folder selector. Tab **2** and
`room audit --json` show net change and the number of intervals with growth once there
are comparable readings. A failed scan doesn't count as a measurement.
Growth helps locate recurring sources; it is not an estimate of savings.

### Review recovery batches

`room recovery` and tab **5** use a separate, Git-ignored `recovery.local.ts`.
Export a named `recovery` object of type `Recovery` from `./recovery.ts`, or
re-export it from a trusted proposal. Like the live config, this is executable
TypeScript. Only foreground review and explicit `discover --with-review` load it. The metadata scanner uses
macOS `/usr/bin/python3` (3.9+) and `lsof`.

`room recovery --json` gives counts, exclusions, private bytes and a forecast
without paths. `room recovery --list <batch>` shows eligible items by size.
`room recovery --reveal <batch> 1` selects the current largest in Finder;
omit the rank for a single-folder batch. Every command rescans, so ranks can
change. No command in this review uploads or removes anything.

The review counts only private APFS storage. It checks complete packages,
reserves iCloud space across all proposed uploads, and excludes cloud batches
when quota is unknown. The forecast assumes every selected item can be
released after review. The service reads live rules separately.
Check free space after each approved batch and stop at the target.

When the current rules fall short, press `c` on Overview, Rules or Review.
Paste the prompt into a local AI chat to find more space and draft a separate
`examples/proposed.run.ts` for review. The prompt includes the free-space
target, current reading and estimated shortfall, without filenames. Copying
does not start a chat or activate a rule. `room prompt` prints the text;
`room prompt --copy` puts it on the Mac clipboard.

`room audit` and `room audit --json` work without a terminal. They compare the
live rule with iCloud quota and count whole files that fit in oldest-first order.
They check the archived files' size and local allocation using metadata, without
downloading their contents. A zero local allocation confirms a file is off disk;
other writes and APFS shared blocks affect the actual change in free space.

`node examples/next.run.ts` prints the proposed monitors and file groups without
activating them. Test profiles can sit inside temp folders and worktrees.
Do not add these sizes or treat the VM's allocation as available space.

## Sample: preview a separate Studio rule

> When Video reaches 80%, archive videos older than 30 days to the mounted
> share on my Mac Studio. Skip anything pinned.

The `Video` entry in [the sample](examples/studio.ts) is:

```ts
Video: {
  limit: "50 GB",
  archive: {
    at: "80%",
    olderThan: "30d",
    skip: file => file.pinned,
    to: "/Volumes/Studio/Video",
  },
},
```

Try it with Node 24.2+ from this directory. No packages to install.

```sh
node preview.ts plan
```

At 40 GB out of 50 GB, `Intro.mov` qualifies. `Trailer.mp4` is pinned and
`Edit.mov` is only two days old. Switch the sample usage in [preview.ts](preview.ts)
to 39 GB and all three stay put. The preview evaluates the TypeScript rule
against example metadata. It never contacts the destination or moves files.

`at` includes the threshold. `olderThan` excludes anything exactly that age.
`skip` is TypeScript, so an agent can add exceptions like
`file => file.pinned || file.name.startsWith("Client-")`. To preview a whole
folder, pass it as one item with `kind: "folder"`, its name, age and pinned
status. The preview trusts that metadata and does not inspect the contents.
Change `to` to point the plan at a different destination.

## Measure your Mac

Review `room config` first. The [example config](room.run.ts) looks for Chrome,
Cap recordings and OpenCode worktrees. Use `room init` on a fresh checkout
to generate paths for your Mac. Only run TypeScript you trust.

```sh
node cli.ts plan
node cli.ts plan --details
node cli.ts plan --json
```

The live scan reports allocated sizes against the configured budgets. The Studio
destination runs in the sample preview only. APFS clones may
share blocks, so allocated sizes do not predict space recovered.

For the lower-level version, [my MacBook stack](examples/macbook.ts) checks
test profiles across Git worktrees, temporary cloud folders and older video
exports for iCloud. Adjust the repo path before running `node cli.ts plan --macbook`.
It uses a 100 GB free-space target.

## Background checks on macOS

Run `node cli.ts start` to check at login and every five minutes while awake.
`node cli.ts` shows a summary. `node cli.ts status` adds storage budgets.
`node cli.ts stop` unloads the LaunchAgent and removes login startup.
Use `node cli.ts history` for the local transfer log. State lives under
`~/Library/Application Support/Room`. Keep this checkout and Node in place.

Monitoring never moves files. Stop the previous service before changing modes:

| Command | Permission |
| --- | --- |
| `node cli.ts start` | Observe only. |
| `node cli.ts start --until-target` | Run approved cleanup and archive rules until `keepFree` is met or candidates run out. |
| `node cli.ts start --auto` | Legacy limited mode: one batch, up to three files and 1 GB, every 24 hours. |

Room checks quota before starting and at least once per minute between uploads
on longer runs. It debits each file, skips files that do not fit during automatic
runs, and remeasures free space between files.
Limited mode reserves the batch before upload, even if interrupted.
Budget overruns are reported, not permission to delete caches or worktrees.

In your active config, use `mac.archive` to narrow the file types, raise the minimum age
or add `skip` exceptions for Downloads. Finder tags and Room pins are always protected.
Omit `mac.archive` and set budget archives and management jobs to review to disable future actions. The next check reads the config;
the active batch continues under the rule it started with.

## Make space, pause and restore

```sh
node cli.ts plan --downloads --all --details
node cli.ts make 20GB --dry-run --json
node cli.ts make 20GB
node cli.ts pause 2h
node cli.ts resume
node cli.ts pin "$HOME/Downloads/keep.mov"
node cli.ts history
node cli.ts restore last
```

`make` asks for total available space, not additional bytes. It follows the
active rule. If the estimate is insufficient, a one-shot request stops before
moving anything. The background service can still reclaim what it can.
`--json` reports free, reserved and missing bytes. Exit 2 means the target
wasn't reached. Pausing lets the current file finish. `unpin` reverses a pin.
History includes incomplete moves. `restore <id>` or `restore last` clones the
download back without overwriting anything, checks its contents and pins its
name. The archived copy remains. For moves before checksum journaling, restore
verifies size and compares the restored copy to the current iCloud contents.

Agents can also coordinate space without allocating large placeholder files:

```ts
import room from "./config.ts";
await room.reserve("30 GB", async () => renderVideo());
```

This lease counts only among participating jobs. It fails if there isn't
enough unreserved space, renews every minute while the event loop is free,
releases on return or error and expires after five minutes without renewal.

## Move a small batch to iCloud Drive

```sh
node cli.ts plan --downloads
node cli.ts apply --downloads --id <plan-id>
```

The second command changes file paths. Review the first command's exact list
and substitute its ID. The Downloads rule can narrow the Mac preset.
It selects up to three eligible `.mov` or `.mp4` files, least recently used
first, directly in Downloads, at most 1,000,000,000 bytes combined. Creation,
modification and recorded access must be more than 30 days ago. Hidden,
Finder-tagged, flagged, linked, pinned and iCloud items are skipped. The
archive queue also skips files with no confirmed private APFS storage.
Room rechecks private bytes and open handles before transferring. Manual
application is separate from automation.

Requires Swift, APFS and signed-in iCloud Drive. Room clones each item without
overwriting into `iCloud Drive/Room/Downloads`, waits for macOS to report
successful upload, checks SHA-256 against the original, removes the original
and confirms Remove Download. Open the video in Finder to download it again.
This is synced storage: deleting the iCloud item deletes it across devices.

If interrupted, earlier items may have moved. Check both folders: an unverified
copy can remain alongside its original, and a verified move can remain downloaded
if eviction failed. Existing destinations are skipped. Check free space
afterward; macOS controls when blocks are released.

## Under the hood

Budget scans are read-only. The proposed design routes each category to its own
APFS volume and lets macOS enforce the volume quota. A quota caps what that
volume can use. It does not reserve space on the rest of the drive. APFS quota
enforcement is not implemented.

Run `node --test room.test.ts` to check the planner and rule boundaries.
