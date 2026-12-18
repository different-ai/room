import { lstatSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { history, inspectQueue } from "./engine.ts";
import { plan } from "./plan.ts";
import { capacity, fitQuota, quota } from "./quota.ts";
import policy from "./config.ts";
import { inspect } from "./service.ts";
import { bytes } from "./room.ts";
import { gb } from "./storage.ts";

export type State = ReturnType<typeof inspect>;
export function activity(s: State, eligible?: number | null) {
  // A manual batch can run without the service. Pauses take effect between files.
  if (s.latest?.outcome === "working" && s.latest.current && s.latest.transfer) return "Archiving";
  if (!s.active) return "Stopped";
  if (s.pausedUntil) return "Paused";
  if (s.mode === "monitor") return "Monitor";
  if (!s.gap) return "Target met";
  if (s.latest?.outcome === "working") return "Archiving";
  if (s.nextBatch && s.nextBatch > Date.now()) return "Daily limit";
  if (s.latest?.outcome === "idle" && s.latest.note === "Remaining videos are busy or pinned." && eligible) return "Busy or pinned";
  if (s.latest?.outcome === "blocked") {
    const empty = /^(No eligible Downloads videos|No more eligible videos)/.test(s.latest.note);
    if (empty) return eligible === 0 ? "Idle" : "Waiting";
    return "Blocked";
  }
  if (eligible === 0) return "Idle";
  return "Waiting";
}
export function recent(events = history()) {
  return events.slice(0,60).map(({at,event,bytes,id}) => ({at,event,bytes,id}));
}
function evidence(conflicts: ReadonlySet<string>) {
  const base = join(homedir(), "Library/Mobile Documents/com~apple~CloudDocs/Room/Downloads");
  const events = history();
  const reviewItems: {id:string;bytes:number;conflict:boolean}[]=[];
  const flag = (e:typeof events[number]) => {
    review++;
    reviewItems.push({id:e.id,bytes:e.bytes,conflict:conflicts.has(e.name)});
  };
  let archived = 0, offDisk = 0, bytes = 0, local = 0, review = 0;
  for (const event of events) {
    if (event.event === "restored") continue;
    if (!["released", "moved"].includes(event.event)) {
      if (Date.now() - Date.parse(event.at) > 16 * 60000) flag(event);
      continue;
    }
    archived++;
    try {
      const meta = lstatSync(join(base,event.name));
      if (!meta.isFile() || meta.size !== event.bytes) { flag(event); continue; }
      if (meta.blocks === 0) { offDisk++; bytes += event.bytes; }
      else local++;
    } catch { flag(event); }
  }
  // No filenames or checksums are needed to show the transfer log.
  return { archived, offDisk, bytes, local, review, reviewItems, recent: recent(events) };
}
export function runProgress(state: State) {
  const run = state.latest;
  return run?.outcome === "working" && run.count
    ? { completed:run.completed, total:run.count, transferred:run.transferred, inFlight:!!run.current } : null;
}
export function scanBudgets(reuse = false) {
  const state = inspect(true);
  return policy.stack.resources.filter(r => r.kind === "budget").map(r => {
    const source = `${r.from.root}/${r.from.pattern}`;
    const cached = state.budgets.find(row => row.name === r.name);
    const background = !state.active ? "stopped" : !cached ? "pending" : cached.error ?? "measured";
    const base = { name:r.name, source, background };
    const result = (used:number,matched:number) => {
      const limit = bytes(r.limit);
      return { ...base, used, limit, matched,
        status: !matched ? "No matches" : used > limit ? "Over budget" : "Within budget" };
    };
    const age = Date.now() - (cached?.measuredAt ?? 0);
    if (reuse && age >= 0 && age < 300_000 && cached?.source === JSON.stringify(r.from) &&
        cached.used != null && cached.matched != null) return result(cached.used,cached.matched);
    try {
      const row = plan({ ...policy.stack, resources: [r] }).rows[0];
      if (row.kind !== "budget") throw new Error("Not a budget");
      return result(row.used,row.items.length);
    } catch { return { ...base, status: "Unreadable", used: null, limit: null, matched: null }; }
  });
}

export function scanArchive() {
  const rule = policy.downloads;
  const cloud = rule ? quota() : null;
  let eligible: number | null = null, count: number | null = null, conflicts: number | null = null;
  let fit: ReturnType<typeof fitQuota> | null = null;
  let queue:ReturnType<typeof inspectQueue>|undefined;
  if (rule) {
    try {
      queue = inspectQueue();
      const p = queue.plan;
      eligible = p.potential; count = p.count; conflicts = p.conflicts;
      if (cloud !== null) fit = fitQuota(p.items,cloud);
    } catch { /* Leave the inventory unknown, rather than claiming there are no candidates. */ }
  }
  const transfers = evidence(queue?.conflicts ?? new Set());
  const state = inspect(true);
  const { active, mode, free, target, gap, reserved, pausedUntil, nextBatch } = state;
  const route = rule ? { from: rule.from, to: rule.to, age: rule.olderThan, files: rule.files } : null;
  const estimate = rule ? capacity(gap,eligible,cloud,fit?.recoverable)
    : { maximum: 0, residual: gap, bound: "No archive rule" };
  const progress = runProgress(state);
  return { at: Date.now(), active, mode, free, target, gap, reserved, pausedUntil, nextBatch,
    cloud, route, eligible, count, conflicts, fit, transfers, progress, breakdown:queue?.breakdown,
    activity: activity(state,eligible), ...estimate };
}
export function audit(reuse = false) {
  const budgets = scanBudgets(reuse);
  return { ...scanArchive(), budgets };
}

// The dashboard runs these independently so a large folder never delays the archive result.
if (import.meta.main) {
  if (process.argv[2] === "folders") console.log(JSON.stringify(scanBudgets(process.argv[3] === "cached")));
  if (process.argv[2] === "archive") console.log(JSON.stringify(scanArchive()));
}

export type Audit = ReturnType<typeof audit>;
export function printAudit(a: Audit) {
  const fmt = (value: number | null) => value === null ? "unknown" : gb(value);
  const filled = Math.min(32, Math.round(32 * a.free / (a.target + a.reserved)));
  return [
    `Room · ${a.activity} · Snapshot ${new Date(a.at).toLocaleTimeString()}`,
    `${gb(a.free)} free / ${gb(a.target)} target${a.reserved ? ` · ${gb(a.reserved)} held for jobs` : ""}`,
    `${"━".repeat(filled)}${"─".repeat(32-filled)}  ${a.gap ? `${gb(a.gap)} short` : "Target met"}`,
    "",
    ...(a.route ? [`iCloud: ${fmt(a.cloud)} available · ${a.count ?? "?"} eligible files (${fmt(a.eligible)})`] : []),
    a.maximum === null ? `Recovery unknown · ${a.bound}` :
      `Up to ${fmt(a.maximum)} toward target · ${fmt(a.residual)} still needed · ${a.bound}`,
    ...(a.progress ? [`This run: ${a.progress.completed}/${a.progress.total} verified · ${gb(a.progress.transferred)} transferred`] : []),
    a.route ? `Archive: ${a.route.from} → ${a.route.to} · ${a.route.files.join(", ")} · older than ${a.route.age} · ${a.mode}` : "No archive rule",
    ...(a.fit?.skipped ? [`${a.fit.skipped} files too large for remaining quota`] : []),
    `${a.transfers.offDisk}/${a.transfers.archived} archived files off disk · ${a.transfers.local} downloaded · ${a.transfers.review} to review`,
    "",
    ...a.budgets.map(b => `${b.name}: ${fmt(b.used)} / ${fmt(b.limit)} · ${b.status} · monitor only` +
      (b.background === "measured" ? "" : ` · background: ${b.background}`)),
  ].join("\n");
}
