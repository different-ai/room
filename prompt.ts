import { execFileSync } from "node:child_process";
import { gb } from "./storage.ts";
import { configName } from "./config.ts";

type Space = {
  target: number;
  free: number;
  reserved: number;
  residual: number | null;
  count?: number | null;
  conflicts?: number | null;
  route?: unknown;
};

// Only measurements go on the clipboard, never file names, paths from the scan, or executable config.
export function spacePrompt({target,free,reserved,residual,count,conflicts,route}: Space) {
  const size = (n:number) => gb(n).replace(".00 GB"," GB");
  const held = reserved ? `, with ${size(reserved)} reserved for jobs` : "";
  const short = residual === null ? " Current rule coverage is unknown." :
    residual ? ` Even after eligible transfers, I may still need about ${size(residual)} more.` : "";
  const queue = route===null ? " No live archive rule." : count==null ? "" :
    ` Last queue: ${count} eligible${conflicts==null ? "" : `, ${conflicts} conflict${conflicts===1 ? "" : "s"}`}.`;
  return [
    `Help me keep ${size(target)} free on this Mac. I had ${size(free)} free at the last check${held}.${queue}${short}`,
    `In the Room checkout, read AGENTS.md, ${configName} and any management.local.json first. Run \`node cli.ts audit --json\`, \`node cli.ts actions --json\` and \`node cli.ts maintenance --json\`. Explain the service mode, queue, blockers, next age threshold and shortfall. Recommend a specific onOver response for each growing or over-budget folder. Draft new rules in review mode only. Check app ownership and dependencies before proposing cleanup. Respect stricter local rules.`,
    "If recovery.local.ts exists, inspect it and its imports first. If trusted, run `node cli.ts discover --with-review --json`; otherwise run `node cli.ts discover --json`. Use one combined forecast. Never add overlapping scans, previous transfers, VM totals, shared blocks or uncredited bytes. Recheck changed snapshots, whole-item iCloud capacity and reservations.",
    "Use local metadata only. Look beyond these folders: trace growth to specific generated caches, builds, exports, complete projects or replaceable app downloads. Compare budget growth over the measured intervals. Separate repeated growth from one-time size; if history is insufficient say so. Skip active, recent, pinned, linked, cloud-only or conflicting items. Preserve entire projects, dependencies and working copies.",
    "Rank narrow recurring rules and one-time reviews separately. Give the source pattern, trigger, exclusions, destination or owning app, verification and restore steps, private GB now, and evidence for recurrence. Show what can run today, what requires approval and what needs code. Report actual free space, conditional forecast and remaining gap. Never promise ongoing coverage from a one-time cleanup.",
    "Draft an inactive Git-ignored examples/proposed.run.ts (choose a fresh name). Use Room.run only for supported rules and a named Recovery plan for manual batches. Follow AGENTS.md to validate a read-only preview. Leave the live config, service and pins alone. Do not move, upload or delete files.",
  ].join("\n\n");
}

export function copyPrompt(prompt: Space | string) {
  execFileSync("/usr/bin/pbcopy", [], {
    input: typeof prompt === "string" ? prompt : spacePrompt(prompt), timeout: 2000, stdio: ["pipe","ignore","ignore"],
  });
}
