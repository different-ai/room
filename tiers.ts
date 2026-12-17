import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { homedir } from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import { Local, Room, bytes } from "./room.ts";
import { plan } from "./plan.ts";

type Usage = Readonly<{
  path: string;
  used: number;
  limit: number;
  percent: number;
  free: number;
}>;
type Tier = {
  at: `${number}%`;
  when?: (usage: Usage) => boolean;
  run: (usage: Usage) => unknown;
  repeatEveryMs?: number;
};

/** One in-process watcher. The highest matching tier wins each check. */
export function folder(config: {
  path: string;
  limit: Parameters<typeof bytes>[0];
  tiers: readonly Tier[];
}) {
  const input = config.path.startsWith("~/") ? resolve(homedir(), config.path.slice(2)) : resolve(config.path);
  if (!lstatSync(input).isDirectory()) throw new Error("Choose a directory, not a symlink.");
  const path = realpathSync(input);
  const name = basename(path);
  if (!name || /[*?[\]{}()]/.test(name)) throw new Error("Expected a literal folder name.");
  const stack = Room.Stack("Tiers", function* () {
    const disk = yield* Local.Disk("Volume", { path, keepFree: "1 MB" });
    yield* disk.budget("Folder", { from: Local.folders(dirname(path), name), limit: config.limit });
  });
  const tiers = config.tiers.map(tier => {
    const threshold = Number(tier.at.slice(0, -1));
    if (!/^\d+(\.\d+)?%$/.test(tier.at) || !(threshold > 0 && threshold <= 100))
      throw new Error("Thresholds must be above 0% and at most 100%.");
    if (tier.repeatEveryMs !== undefined && (!Number.isSafeInteger(tier.repeatEveryMs) || tier.repeatEveryMs <= 0))
      throw new Error("Use a positive repeat interval.");
    return { ...tier, threshold, last: -Infinity };
  }).sort((a,b) => b.threshold - a.threshold);
  if (!tiers.length || new Set(tiers.map(t => t.threshold)).size !== tiers.length)
    throw new Error("Supply distinct tiers.");

  function measure(): Usage {
    const [disk, budget] = plan(stack).rows;
    if (disk.kind !== "disk" || budget.kind !== "budget" || budget.items.length !== 1 || budget.items[0].path !== path)
      throw new Error("Folder unavailable; no action taken.");
    return { path, used: budget.used, limit: budget.limit, percent: 100 * budget.used / budget.limit, free: disk.free };
  }
  let checking = false;
  async function check() {
    if (checking) throw new Error("A check is already running.");
    checking = true;
    try {
      const usage = measure();
      for (const t of tiers) if (usage.percent < t.threshold) t.last = -Infinity;
      const tier = tiers.find(t => usage.percent >= t.threshold && (t.when?.(usage) ?? true));
      if (!tier) return { usage, action: null };
      if (Number.isFinite(tier.last) && (!tier.repeatEveryMs || Date.now() - tier.last < tier.repeatEveryMs))
        return { usage, action: null };
      await tier.run(usage);
      // A jump straight to a higher tier also satisfies lower one-shot thresholds.
      for (const t of tiers) if (t.threshold <= tier.threshold) t.last = Date.now();
      return { usage, action: tier.at };
    } finally { checking = false; }
  }
  async function watch(intervalMs = 300_000) {
    if (!Number.isInteger(intervalMs) || intervalMs < 1 || intervalMs > 2_147_483_647)
      throw new Error("Invalid check interval.");
    while (true) {
      await check();
      await wait(intervalMs);
    }
  }
  return { measure, check, watch };
}
