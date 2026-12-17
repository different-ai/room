# Room

Storage as code for macOS. [See my full config](room.run.ts) or [start with three limits](simple.ts).

```ts
import { room } from "./policy.ts";

export default room({
  Chrome: "10 GB",
  Video:  "50 GB",
  Agents: "150 GB",
});
```

## Give an agent a rule

> When Video reaches 80%, archive videos older than 30 days to the mounted
> share on my Mac Studio. Skip anything pinned.

The `Video` entry in [room.run.ts](room.run.ts) becomes:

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

Review [the directory mappings](policy.ts) first. They look for the Chrome
profile directory, Cap recordings and OpenCode worktrees. These are local
paths, so change them to suit your machine. Only run TypeScript you trust.

```sh
node cli.ts plan
node cli.ts plan --details
node cli.ts plan --json
```

The live scan reports allocated sizes against the three budgets. The archive
condition and pinned flag run in the sample preview only. APFS clones may
share blocks, so allocated sizes do not predict space recovered.

For the lower-level version, [my MacBook stack](examples/macbook.ts) checks
test profiles across Git worktrees, temporary cloud folders and older video
exports for iCloud. Adjust the repo path before running `node cli.ts plan --macbook`.
It uses a 100 GB free-space target.

## Under the hood

Room is read-only today. The proposed design routes each category to its own
APFS volume and lets macOS enforce the volume quota. A quota caps what that
volume can use. It does not reserve space on the rest of the drive. Automatic
transfers and quota enforcement are not implemented.

Run `node --test room.test.ts` to check the planner and rule boundaries.
