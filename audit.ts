import { lstatSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { history, preview } from "./engine.ts";
import { plan } from "./plan.ts";
import { capacity, fitQuota, quota } from "./quota.ts";
import policy from "./config.ts";
import { inspect } from "./service.ts";
import { gb } from "./storage.ts";

export type State = ReturnType<typeof inspect>;
export function activity(s: State) {
  if (!s.active) return "Stopped";
  if (s.pausedUntil) return "Paused";
  if (s.mode === "monitor") return "Monitor";
  if (!s.gap) return "Target met";
  if (s.latest?.outcome === "working") return "Archiving";
  if (s.nextBatch && s.nextBatch > Date.now()) return "Daily limit";
  if (s.latest?.outcome === "blocked") return "Blocked";
  return "Waiting";
}
export function recent(events = history()) {
  return events.slice(0,60).map(({at,event,bytes,id}) => ({at,event,bytes,id}));
}
function evidence() {
  const base = join(homedir(), "Library/Mobile Documents/com~apple~CloudDocs/Room/Downloads");
  const events = history();
  let archived = 0, offDisk = 0, bytes = 0, local = 0, review = 0;
  for (const event of events) {
    if (event.event === "restored") continue;
    if (!["released", "moved"].includes(event.event)) {
      if (Date.now() - Date.parse(event.at) > 16 * 60000) review++;
      continue;
    }
    archived++;
    try {
      const meta = lstatSync(join(base,event.name));
      if (!meta.isFile() || meta.size !== event.bytes) { review++; continue; }
      if (meta.blocks === 0) { offDisk++; bytes += event.bytes; }
      else local++;
    } catch { review++; }
  }
  // No filenames or checksums are needed to show the transfer log.
  return { archived, offDisk, bytes, local, review, recent: recent(events) };
}
export function runProgress(state: State) {
  const run = state.latest;
  return run?.outcome === "working" && run.count
    ? { completed:run.completed, total:run.count, transferred:run.transferred, inFlight:!!run.current } : null;
}
export function audit() {
  const measured = policy.stack.resources.filter(r => r.kind === "budget").map(r => {
    const source = `${r.from.root}/${r.from.pattern}`;
    try {
      const row = plan({ ...policy.stack, resources: [r] }).rows[0];
      if (row.kind !== "budget") throw new Error("Not a budget");
      return { name: row.name, source, used: row.used, limit: row.limit, matched: row.items.length,
        status: !row.items.length ? "No matches" : row.over ? "Over budget" : "Within budget" };
    } catch { return { name: r.name, source, status: "Unreadable", used: null, limit: null, matched: null }; }
  });
  const rule = policy.downloads;
  const cloud = rule ? quota() : null;
  let eligible: number | null = null, count: number | null = null, conflicts: number | null = null;
  let fit: ReturnType<typeof fitQuota> | null = null;
  if (rule) {
    try {
      const p = preview(false);
      eligible = p.potential; count = p.count; conflicts = p.conflicts;
      if (cloud !== null) fit = fitQuota(p.items,cloud);
    } catch { /* Leave the inventory unknown, rather than claiming there are no candidates. */ }
  }
  const transfers = evidence();
  const state = inspect(true);
  const budgets = measured.map(b => {
    const observed = state.budgets.find(row => row.name === b.name);
    const background = !state.active ? "stopped" : !observed ? "pending" : observed.error ?? "measured";
    return { ...b, background };
  });
  const { active, mode, free, target, gap, reserved, pausedUntil, nextBatch } = state;
  const route = rule ? { from: rule.from, to: rule.to, age: rule.olderThan, files: rule.files } : null;
  const estimate = rule ? capacity(gap,eligible,cloud,fit?.recoverable)
    : { maximum: 0, residual: gap, bound: "No archive rule" };
  const progress = runProgress(state);
  return { at: Date.now(), active, mode, free, target, gap, reserved, pausedUntil, nextBatch,
    budgets, cloud, route, eligible, count, conflicts, fit, transfers, progress,
    activity: activity(state), ...estimate };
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
