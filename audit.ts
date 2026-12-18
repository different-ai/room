import { lstatSync } from "node:fs";
import { join } from "node:path";
import { history, inspectQueue, destination, automaticRoutes, targetQueue, select, budgetQueue, extraJobs } from "./engine.ts";
import { location, responseText } from "./actions.ts";
import { plan } from "./plan.ts";
import { capacity, fitQuota, quota } from "./quota.ts";
import policy, { configPath } from "./config.ts";
import { inspect } from "./service.ts";
import { growth, readGrowth } from "./growth.ts";
import { bytes } from "./room.ts";
import { rules } from "./jobs.ts";
import { file, gb, hash, init, read, save } from "./storage.ts";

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
  if (s.latest?.outcome === "idle" && /^Remaining (files|videos) are busy or pinned/.test(s.latest.note) && eligible) return "Busy or pinned";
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
  const events = history();
  const reviewItems: {id:string;bytes:number;conflict:boolean}[]=[];
  const flag = (e:typeof events[number]) => {
    review++;
    reviewItems.push({id:e.id,bytes:e.bytes,conflict:(!e.folder || e.folder==="Downloads") && conflicts.has(e.name)});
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
      const meta = lstatSync(join(destination(event.folder),event.name));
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
// Screen data only. Never use a saved scan to choose files for a transfer.
type Screens = { archive: ReturnType<typeof scanArchive>; folders: ReturnType<typeof scanBudgets> };
const displayKey = () => hash(configPath+read(configPath)+JSON.stringify([policy.stack,rules()]));
export function savedScreen<K extends keyof Screens>(part:K, maxAge=86400_000): {at:number; data:Screens[K]} | undefined {
  try {
    const record=JSON.parse(read(file(`display-${part}.json`)));
    const age=Date.now()-record.at;
    if (age>=0 && age<maxAge && record.key===displayKey() && record.data) return record;
  } catch { /* Cold start or incomplete cache. */ }
}
export function saveScreen<K extends keyof Screens>(part:K,data:Screens[K]) {
  try {
    init();
    save(file(`display-${part}.json`),JSON.stringify({key:displayKey(),at:Date.now(),data}));
  } catch { /* A read-only home must still be able to display the live scan. */ }
}

export function scanBudgets(reuse = false) {
  const state = inspect(true);
  const history = readGrowth();
  const recentFolders: {name:string;source:string;measuredAt?:number;used?:number;matched?:number}[]|undefined=
    reuse ? savedScreen("folders",300_000)?.data : undefined;
  return policy.stack.resources.filter(r => r.kind === "budget").map(r => {
    const source = `${r.from.root}/${r.from.pattern}`;
    const selector = JSON.stringify(r.from);
    const cached = state.budgets.find(row => row.name === r.name && (!row.source || row.source === selector));
    const background = !state.active ? "stopped" : !cached ? "pending" : cached.error ?? "measured";
    const base = { name:r.name, source, background, growth:null, response:responseText(r.onOver,r.from.pattern,state.mode==="target") };
    const result = (used:number,matched:number,measuredAt=Date.now(),stale=false) => {
      const limit = bytes(r.limit);
      return { ...base, used, limit, matched, measuredAt,
        growth:stale ? null : growth(history,{source:selector,used,measuredAt}),
        status: !matched ? "No matches" : used > limit ? "Over budget" : "Within budget" };
    };
    const age = Date.now() - (cached?.measuredAt ?? 0);
    // launchd publishes the complete batch after the last directory finishes.
    // Don't start a competing multi-minute du while its successor is pending.
    const timedOut=cached?.error==="scan timed out";
    const display=reuse ? recentFolders?.find(b=>b.name===r.name && b.source===source) : undefined;
    if (display?.measuredAt && display.measuredAt>(cached?.measuredAt??0) && Date.now()-display.measuredAt<300000 &&
        display.used!=null && display.matched!=null) return result(display.used,display.matched,display.measuredAt);
    if (reuse && age >= 0 && age < (state.active ? 900_000 : 300_000) && cached?.source === JSON.stringify(r.from) &&
        cached.used != null && cached.matched != null) return result(cached.used,cached.matched,cached.measuredAt,timedOut);
    try {
      const row = plan({ ...policy.stack, resources: [r] }).rows[0];
      if (row.kind !== "budget") throw new Error("Not a budget");
      return result(row.used,row.items.length);
    } catch { return { ...base, status: "Unreadable", used: null, limit: null, matched: null }; }
  });
}

export function scanArchive() {
  const state = inspect(true);
  const extras=state.mode==="target" ? automaticRoutes() : [];
  const jobs=state.mode==="target" ? extraJobs() : [];
  const additional=jobs.length>0;
  const first=jobs[0];
  const rule = policy.downloads ?? extras[0] ?? (first && {
    ...location(first==="zips"?"ZIPs":first==="cap"?"Cap":"Ableton"),
    olderThan:`${rules()[first]!.hours}h`,files:[first==="zips"?"*.zip":first==="cap"?"*.cap":"* Temp Project"]});
  const cloud = rule ? quota() : null;
  let eligible: number | null = null, count: number | null = null, conflicts: number | null = null;
  let fit: ReturnType<typeof fitQuota> | null = null;
  let queue:ReturnType<typeof inspectQueue>|undefined;
  const queues:Record<string,{count:number;potential:number}>={};
  let unavailable:string[]=[];
  if (rule) {
    try {
      if (policy.downloads) queue = inspectQueue();
      const primary=queue?.plan ?? select([],false);
      const p = extras.length || additional ? targetQueue(primary) : {...primary,unavailable:[]};
      unavailable=p.unavailable;
      for (const item of p.items) {
        const group=queues[item.folder??"Downloads"]??={count:0,potential:0};
        group.count++;
        group.potential+=item.allocated;
      }
      eligible = p.potential; count = p.count; conflicts = p.conflicts;
      if (cloud !== null) fit = fitQuota(p.items,cloud,additional || extras.length>0);
    } catch { /* Leave the inventory unknown, rather than claiming there are no candidates. */ }
  }
  const transfers = evidence(queue?.conflicts ?? new Set());
  const { active, mode, free, target, gap, reserved, pausedUntil, nextBatch } = state;
  const next=extras.find(r=>r.folder===state.latest?.transfer?.folder);
  const display=next ?? rule;
  const route = display ? { from: display.from, to: display.to, age: display.olderThan, files: display.files } : null;
  const estimate = rule ? capacity(gap,eligible,cloud,fit?.recoverable)
    : { maximum: 0, residual: gap, bound: "No archive rule" };
  const progress = runProgress(state);
  return { at: Date.now(), active, mode, free, target, gap, reserved, pausedUntil, nextBatch,
    cloud, route, eligible, count, conflicts, fit, transfers, progress, queues, unavailable, multiple:additional || extras.length>0,
    breakdown:queue?.breakdown,
    activity: activity(state,eligible), ...estimate };
}
export function budgetActions() {
  const state=inspect(true);
  const cloud=policy.routes.length ? quota() : null;
  const rows=policy.stack.resources.filter(r=>r.kind==="budget").map(b=>{
    const response=responseText(b.onOver,b.from.pattern,state.mode==="target");
    const latest=state.budgets.find(row=>row.name===b.name && row.source===JSON.stringify(b.from));
    const over=latest && !latest.error && latest.used!=null ? Math.max(0,latest.used-bytes(b.limit)) : null;
    const base={name:b.name,limit:bytes(b.limit),over,measuredAt:latest?.measuredAt,...response};
    const route=policy.routes.find(r=>r.budget===b);
    if (!route) return base;
    try {
      const queue=budgetQueue(route);
      const fit=cloud===null ? null : fitQuota(queue.items,cloud);
      return {...base,over:queue.over,measuredAt:Date.now(),count:queue.items.length,conflicts:queue.conflicts,
        potential:fit?.recoverable ?? null,quotaSkips:fit?.skipped ?? null};
    } catch { return {...base,over:null,error:"Scan unavailable"}; }
  });
  return {mode:"preview",service:state.mode,gap:state.gap,cloud,rows};
}
export function audit(reuse = false) {
  const budgets = scanBudgets(reuse);
  return { ...scanArchive(), budgets };
}

// The dashboard runs these independently so a large folder never delays the archive result.
if (import.meta.main) {
  const part=process.argv[2];
  if (part==="folders" || part==="archive") {
    const result=part==="folders" ? scanBudgets(process.argv[3]==="cached") : scanArchive();
    if (process.argv[4]==="display") saveScreen(part,result);
    console.log(JSON.stringify(result));
  }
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
    ...a.budgets.map(b => `${b.name}: ${fmt(b.used)} / ${fmt(b.limit)} · ${b.status} · ${b.response.label}` +
      (b.background === "measured" ? "" : ` · background: ${b.background}`)),
  ].join("\n");
}
