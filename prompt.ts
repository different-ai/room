import { execFileSync } from "node:child_process";
import { gb } from "./storage.ts";
import { configName } from "./config.ts";

type Space = {
  target: number;
  free: number;
  reserved: number;
  residual: number | null;
};

// Only measurements go on the clipboard, never file names, paths from the scan, or executable config.
export function spacePrompt({target,free,reserved,residual}: Space) {
  const size = (n:number) => gb(n).replace(".00 GB"," GB");
  const held = reserved ? `, with ${size(reserved)} reserved for jobs` : "";
  const short = residual ? ` Even after eligible transfers, I may still need about ${size(residual)} more.` : "";
  return [
    `Find more space on this Mac and draft a new Room rule set to keep ${size(target)} free. I had ${size(free)} free at the last check${held}.${short}`,
    `In the Room checkout, read ${configName} and refresh the numbers with \`node cli.ts audit --json\`. Use local metadata to find the largest safe opportunities beyond the current rules. Check iCloud capacity, skip pinned or active items, and avoid counting overlapping folders, shared APFS blocks or ongoing transfers twice.`,
    "Rank the options by realistic GB recoverable and explain any risks. Show projected free space and whether the new rules would reach my target.",
    "Write a separate, inactive examples/proposed.run.ts using Room.run, yield* and explicit paths. Use a new filename if it exists. Preserve the current protections. Validate with a read-only preview and flag any unsupported actions. Leave the live config and service alone. Do not move, upload or delete files.",
  ].join("\n\n");
}

export function copyPrompt(prompt: Space | string) {
  execFileSync("/usr/bin/pbcopy", [], {
    input: typeof prompt === "string" ? prompt : spacePrompt(prompt), timeout: 2000, stdio: ["pipe","ignore","ignore"],
  });
}
