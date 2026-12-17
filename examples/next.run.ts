// Read-only proposal. From the Room checkout: node examples/next.run.ts
import { lstatSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { preview as previewDownloads } from "../engine.ts";
import { plan } from "../plan.ts";
import { Apple, Local, Room } from "../policy.ts";
import { Git, Room as Preview } from "../room.ts";
import { fitQuota, quota } from "../quota.ts";
import { gb } from "../storage.ts";

const next = Room.run("MacBook", function* () {
  const mac = yield* Local.Disk("Internal", { keepFree: "100 GB" });
  const backup = yield* Apple.iCloud("Backup", { folder: "Room/Downloads" });

  yield* mac.archive("Old videos", {
    from: Local.files(["~/Downloads"], ["*.mov", "*.mp4"]),
    to: backup,
    after: "30d",
    skip: file => file.pinned,
  });

  yield* mac.budget("Chrome", {
    path: "~/Library/Application Support/Google/Chrome",
    limit: "10 GB",
  });

  yield* mac.budget("Video", {
    path: "~/Library/Application Support/so.cap.desktop/recordings/*.cap",
    limit: "50 GB",
  });

  yield* mac.budget("Agents", {
    path: "~/.local/share/opencode/worktree/*/*",
    limit: "150 GB",
  });

  // Review thresholds only. Temporary directories can contain active worktrees.
  yield* mac.budget("OpenCode temp", {
    from: Local.folders(tmpdir(), "opencode"),
    limit: "20 GB",
  });

  yield* mac.budget("Local cloud", {
    from: Local.folders(tmpdir(), "openwork-cloud-*"),
    limit: "5 GB",
  });
});

export default next;

// Some profiles are inside Agents or OpenCode temp. Room rejects nested sources
// in one plan, so measure this cross-section independently and never add it up.
const browsers = Room.run("Test profiles", function* () {
  const mac = yield* Local.Disk("Internal", { keepFree: "100 GB" });
  yield* mac.budget("Test browsers", {
    from: Git.worktrees("~/openwork-repo", "evals/results/.surfaces/*/*/chrome-profile"),
    limit: "10 GB",
  });
});

// Metadata only. This preview graph cannot be installed as a live Room.run policy.
const reviewFiles = Preview.Stack("Review only", function* () {
  const mac = yield* Local.Disk("Internal", { keepFree: "100 GB" });
  const draft = yield* Apple.iCloud("Proposed", { folder: "Room/Review" });
  yield* mac.archive("Desktop videos", {
    from: Local.files(["~/Desktop"], ["*.mov", "*.mp4"]), to: draft, after: "30d",
  });
  yield* mac.archive("Downloads ZIPs", {
    from: Local.files(["~/Downloads"], ["*.zip"]), to: draft, after: "30d",
  });
});

export function review() {
  const monitors = [...next.stack.resources,...browsers.stack.resources]
    .filter(r => r.kind === "budget")
    .filter(r => ["OpenCode temp","Local cloud","Test browsers"].includes(r.name))
    .map(r => {
      try {
        const row = plan({ name: next.stack.name, resources:[r] }).rows[0];
        if (row.kind === "budget")
          return { name:r.name, used:row.used, limit:row.limit, over:row.over, count:row.items.length };
      } catch { /* A failure to scan one root must not hide other results. */ }
      return { name:r.name, used:null, limit:null, over:null, count:null };
    });
  const files = reviewFiles.resources.filter(r => r.kind === "archive").map(r => {
    try {
      const row = plan({ name:reviewFiles.name, resources:[r] }).rows[0];
      if (row.kind === "archive") return { name:r.name, used:row.used, count:row.items.length };
    } catch { /* Missing or protected folder. */ }
    return { name:r.name, used:null, count:null };
  });
  let vm: number | null = null;
  try {
    const disk = lstatSync(join(homedir(),".colima/_lima/colima/diffdisk"));
    if (disk.isFile()) vm = disk.blocks * 512;
  } catch { /* VM is optional. */ }
  return { at: Date.now(), monitors, files, vm };
}
export type Review = ReturnType<typeof review>;

function printCapacity() {
  const remaining = quota();
  console.log(`\niCloud free: ${remaining === null ? "unknown" : gb(remaining)}`);
  try {
    const { count, potential, items } = previewDownloads(false);
    console.log(`Live Downloads rule: ${count} eligible · ${gb(potential)} local upper bound`);
    if (remaining !== null) {
      console.log(`At most ${gb(fitQuota(items,remaining).recoverable)} after accounting for iCloud quota.`);
    }
  } catch {
    console.log("Downloads inventory unavailable; recovery unknown.");
  }
}

if (import.meta.main) {
  const results = review();
  if (process.argv.includes("--json")) console.log(JSON.stringify(results));
  else {
    const disk = plan({ ...next.stack, resources:next.stack.resources.filter(r => r.kind === "disk") }).rows[0];
    if (disk.kind === "disk")
      console.log(`${gb(disk.free)} free / ${gb(disk.target)} target · ${gb(disk.shortfall)} short`);
    console.log("Proposed monitors · allocated space / budget · read only");
    for (const b of results.monitors)
      console.log(`${b.name.padEnd(16)} ${b.used === null ? "unknown" : `${gb(b.used)} / ${gb(b.limit)}${b.over ? ` · ${gb(b.over)} over` : ""}`}`);
    console.log("Test browsers overlap other budgets. Do not add these sizes.");
    console.log("\nReview only · created and modified over 30 days ago");
    for (const f of results.files)
      console.log(`${f.name.padEnd(16)} ${f.used === null ? "unknown" : `${f.count} files · ${gb(f.used)} allocated`}`);
    if (results.vm !== null) console.log(`Colima VM        ${gb(results.vm)} allocated · check volumes and backups separately`);
    console.log("Allocated bytes are not estimated savings. No new transfers enabled.");
    printCapacity();
  }
}
