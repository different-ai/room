# Set up Room on a Mac

Finish with working settings and a plan the person has seen. Default to 100 GB free.
Never turn on a rule, move, delete or restore anything without being asked.

1. Reuse `~/room` if it exists. Otherwise clone `https://github.com/different-ai/room.git`
   there. Don't overwrite a folder or switch someone's branch.
2. Check for Apple silicon, macOS 15+, Xcode Command Line Tools and Blood 0.0.22
   (`blood -V`). Build with `sh build.sh`. If `~/.local/bin/room` is free, link it to
   `.room-build/room`. Don't edit shell profiles.
3. Run `room init`, or `room init "75 GB"` for another goal. If settings exist, keep them.
4. Run `room prompt` and follow it. It lists what uses space, what each rule can do and what to
   ask the person. Write a draft file, check it with `room try <draft>`, and switch with
   `room use <draft>` only after they agree. New rules start in `review`.
5. Run `room status` and `room plan`. Report free space, the goal, folders over budget,
   what each rule would do, and the gap that would remain. A folder over budget is not
   space that can be freed. If something can't be measured, say so.
6. Ask which rules to turn on, then use `room on <rule>`. Deleting is permanent, so name
   exactly what a rule deletes. Offer `room start` last.

If someone has an earlier version (`room.local.ts`, `management.local.json`), copy its
goal, limits and rule modes into `room.json`. A rule keeps the mode it had. `room start`
replaces the old background job, so ask first.

## Working on Room

- `blood test` must pass. For changes to `archive.blood`, `project.blood` or `mac.blood`,
  also run `room test`. It uses the real iCloud with files it makes up.
- Never test on someone's own folders, and never commit paths, names or sizes from a real
  Mac. `docs/` pictures come from `room demo`.
- Every failure is a `Stop` with plain words. If in doubt, leave the file alone.
