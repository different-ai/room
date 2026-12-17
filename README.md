# Room

**Storage as code for macOS.** Instead of freeing up 100 GB once, tell Room
you want to *keep* 100 GB free. Set the target and the rules in TypeScript.
Room shows what fits, what it could move, and how far short you'd still be.

## Quick start

**Paste this into your agent CLI to get started:**

```text
Set up https://github.com/different-ai/room/tree/config on my Mac.
Follow AGENTS.md. Aim for 100 GB free and tailor the folder budgets
to this Mac. Show me a read-only plan. Ask before moving files or
starting a background service.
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
git clone --branch config https://github.com/different-ai/room.git ~/room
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
budgets independently. A budget never authorizes a move or deletion.

## Live terminal dashboard

Run `room tui` in Terminal. The dashboard uses OpenTUI with a local macOS Bun runtime.
The service and text commands use Node 24.2+. In a chat code block or when
input or output is piped, `room tui` prints a single overview snapshot
and exits. Run it in macOS Terminal for keyboard controls and live updates.

| Key | View |
| --- | --- |
| `1` | Folder budgets, the Make Room locker and the current transfer. |
| `2` | Rule coverage, remaining iCloud capacity and folders that can only be scanned in the foreground. |
| `3` | Recent transfer events and move IDs, without filenames. |
| `4` | The active TypeScript config. |
| `5` | Run [the separate proposal](examples/next.run.ts) as a read-only scan. It can take a minute to measure large folders. |

The **Make Room** locker divides the free-space goal (including any job
reservations) into 100 slots. At 100 GB, each slot is 1 GB. `□` is free now,
`↑` is space the current rule could recover, and `■` is the remaining gap.
If the estimate is unavailable, the solid squares show the current gap.
Slots are rounded; the numbers beside them show the measured amounts.
Only a new free-space reading can open a slot. An upload alone doesn't count.

Use Tab or left/right to switch views, up/down to scroll, `r` to refresh and
`q` to quit. The dashboard samples free space and progress every three seconds.
It audits the archive and folders at startup and every five minutes. The Review
scan runs only when first opened or refreshed. Exiting the view leaves the
LaunchAgent running. The amber arrows and transfer line pulse only during an
active transfer. The count advances after verification and eviction. Set
`ROOM_REDUCE_MOTION=1` to keep both indicators still.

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
| `node cli.ts start --until-target` | Archive one eligible Downloads video at a time until `keepFree` is met or candidates run out. This may move every matching file. |
| `node cli.ts start --auto` | Legacy limited mode: one batch, up to three files and 1 GB, every 24 hours. |

Room checks quota before starting and at least once per minute between uploads
on longer runs. It debits each file, skips files that do not fit during automatic
runs, and remeasures free space between files.
Limited mode reserves the batch before upload, even if interrupted.
Budget overruns are reported, not permission to delete caches or worktrees.

In your active config, use `mac.archive` to narrow the file types, raise the minimum age
or add `skip` exceptions. Only Downloads MOV/MP4 → iCloud Drive/Room/Downloads
is supported for live transfers. Finder tags and Room pins are always protected.
Omit `mac.archive` to disable future archiving. The next check reads the config;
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
Finder-tagged, flagged, linked, pinned and iCloud items are skipped. Open files
are checked again at transfer. Manual application is separate from automation.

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
