# Room

**Keep space free on your Mac.** Set a goal. When space runs low, Room moves old
files to iCloud Drive, clears things that can be made again, and stops as soon as
the goal is met. Anything it moved comes back with one click.

![Room showing an example Mac while old build caches are deleted](docs/room.png)

**[Watch the 29-second example](docs/room.mp4)**

Each block is a folder, and pale blocks are ones your settings don't cover yet. A bigger footprint means more space used. The line around
the wall is the folder's budget, and only the part above it turns orange. The tiled
floor is your goal: every lit tile is 1% of it. Files that leave for iCloud go through the
doorway. Things Room deletes break apart where they stand.

## Install

You need an Apple silicon Mac with macOS 15 or later, Xcode Command Line Tools and
[Blood 0.0.22](https://github.com/anomalyco/blood/releases/tag/v0.0.22).

```sh
git clone https://github.com/different-ai/room.git ~/room
cd ~/room
sh build.sh
mkdir -p ~/.local/bin && ln -s ~/room/.room-build/room ~/.local/bin/room
```

Then:

```sh
room demo     # the example. It never reads or moves anything
room init     # settings for this Mac. Every rule starts in review
room plan     # what each rule would do now, without doing it
room          # the window
room start    # check every five minutes
```

### Let your agent write the settings

Press **Copy setup prompt** in the window, or run `room prompt`. Room measures the places
that usually grow, then copies a prompt with those sizes, your settings and the questions
only you can answer. It has folder names and sizes in it, and no names of your files. Paste
it into Claude Code, Codex, OpenCode or OpenWork. Your agent drafts new settings, previews
them with `room try`, and switches with `room use` once you agree.

Installing from scratch? Paste this instead:

```text
Set up https://github.com/different-ai/room on my Mac. Follow AGENTS.md.
Aim to keep 100 GB free. Show me the plan and ask before turning on any rule.
```

## What Room will and won't do

**Files it sends to iCloud.** Room hashes the file, clones it into iCloud Drive and
waits for iCloud to confirm the upload. It hashes both copies again and checks that
nothing changed or opened the file. Only then does it remove the original and free
the space. If any step fails, the original stays where it was.

**Bringing files back.** Use **Bring back** under **Activity**, or `room back <id>`. Room
downloads the file, compares it with the hash it recorded, and puts it where it came
from without overwriting anything. It also pins it, so it stays.

**Whole projects** (Ableton, Cap) travel as one ZIP. Room unpacks a test copy and
compares every file before it uploads, and again before it removes the original.

**Things it deletes.** Only a fixed list of generated files, such as build caches,
test browser caches, rotated logs and models that still match their published
checksum. You can't point a rule at another folder. This can't be undone, so turning such
a rule on in the window takes a second click. **Activity** and `room deleted` list what went.

Room leaves alone anything that is open, recent, pinned, tagged, hard-linked, or
shared with a copy. It never looks inside Dropbox, OneDrive, Google
Drive, Photos or Screen Studio libraries, and it always leaves 10 GB of iCloud
storage unused.

**Permissions.** The first time it works in the background, macOS asks whether Room may
open Downloads, Desktop and other folders. Room waits until you choose **Allow**. macOS
asks again after you rebuild it.

**Time Machine.** macOS keeps hourly snapshots for about a day, and they hold on to
whatever was deleted. Space Room clears can take that long to show up. Room counts what is
on its way, so it doesn't keep clearing to make up for it. `room status` also shows what
macOS can release by itself when an app needs space.

## Settings

`~/Library/Application Support/Room/room.json`

```json
{
  "keepFree": "100 GB",
  "folders": [
    { "name": "Desktop", "path": "~/Desktop", "limit": "15 GB" },
    { "name": "Recordings", "path": "~/Movies/*.cap", "limit": "50 GB", "note": "Shown in the window." }
  ],
  "rules": [
    { "id": "downloads", "mode": "automatic", "hours": 720, "batch": 500 },
    { "id": "zips", "mode": "review", "hours": 720, "batch": 200 }
  ]
}
```

A folder budget only measures. Rules do the work, and only in `automatic` mode.
`hours` is how long something must be untouched. Each rule has a minimum it can't go
below, and `batch` limits how many items it handles in one pass.

| Rule | What it does | Minimum age |
|---|---|---|
| `downloads` | MOV and MP4 files in Downloads to iCloud | 30 days |
| `desktop` | Large screen recordings to iCloud, while Desktop is over budget | 30 days |
| `zips` | Large ZIP files in Downloads to iCloud | 30 days |
| `ableton`, `cap` | Whole unused projects to iCloud | 30 days |
| `checkouts` | Extra Git worktrees with nothing unsaved. The branch and commits stay | 7 days |
| `browser` | Caches of closed test browsers | 2 days |
| `temp` | OpenCode scratch folders holding only logs and caches | 3 days |
| `buildcache`, `scratchcache`, `frames`, `bundles` | Generated development files, while their budget is exceeded | 3 days |
| `rotated` | Numbered old logs | 30 days |
| `whisper`, `diffusion` | Unmodified model downloads | 30 days |

The development rules also need `"repo": "~/your-repo"` and a folder with a `group`
of `outputs`, `claude`, `opencode`, `jobs` or `logs` instead of a `path`.

`checkouts` keeps a worktree if anything in it is changed, new, or ignored and not a usual
build folder, so a `.env` file protects its checkout. If your repo generates other ignored
files, name them: `"remade": ["packages/docs/openapi.json"]`.

## Commands

`room help` lists them all. The ones you'll use most: `room status`,
`room look`, `room moves`,
`room back last`, `room pin <path>`, `room pause 3`, `room off <rule>`, `room stop`.

## Coming from an earlier version

Room was written in TypeScript, Python and Swift before. This version uses the same
journal, pins and locks, so files moved earlier can still be brought back. It reads
`room.json` instead of `room.local.ts`, so run `room init` and copy your limits over.
`room start` replaces the old background job. Before that, the two can't act at the
same time because they share a lock.

A few early moves were logged without a checksum. Those files are still in
`iCloud Drive/Room`, but Room won't restore them for you.

## Development

```sh
blood test                                    # after build.sh: rules, safety checks and the window
.room-build/room test                         # throwaway files: delete one, send two to iCloud and back
sh docs/shot.sh demo 9.8 1320 850 out.png     # render without opening a window
```

Everything is Blood, in `src/`. Start with `archive.blood` for moving files,
`clean.blood` for deleting them, and `shader.blood` for the room itself. Blood is
still pre-alpha, so the compiler version is pinned.
