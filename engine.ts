import { spawnSync } from "node:child_process";
import { fitQuota, quota } from "./quota.ts";
import { existsSync, lstatSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { swiftSource, nativePath } from "./native.ts";
import { randomUUID } from "node:crypto";
import policy from "./config.ts";
import { bytes, duration } from "./room.ts";
import { plan as measure } from "./plan.ts";
import { folders, location, type BudgetRoute, type Folder } from "./actions.ts";
import { rules } from "./jobs.ts";
import { recordSpace } from "./space-log.ts";
import { isProject, projectAction, projects, recordProject, stage } from "./projects.ts";
import { file, free, gb, hash, init, lock, read, reserved, save } from "./storage.ts";

export type Mode = "monitor" | "daily" | "target";
export type Item = { name: string; bytes: number; allocated: number; lastUsed: number; identity: string; conflict: boolean; folder?:Folder };
export type Event = { at: string; id: string; event: string; name: string; bytes: number; hash?: string; folder?:Folder };
const source = (folder:Folder="Downloads") => join(homedir(),location(folder).from.slice(2));
export const destination = (folder:Folder="Downloads") => join(homedir(), "Library/Mobile Documents/com~apple~CloudDocs/Room",folder);
const downloads = source(), archive = destination();
const day = 86400000;
const lastBatch = file("last-batch");
const pausePath = file("paused-until");
const progress = file("progress.json");
const pinPath = (name: string,folder:Folder="Downloads") => file("pins/" + hash(folder==="Downloads" || folder==="ZIPs" ? name : `${folder}/${name}`));
const valid = (name: string) => basename(name) === name && !name.startsWith(".") && !name.includes("\0") && /\.(mov|mp4)$/i.test(name);
const metrics = (target: number) => {
  const available = free(), held = reserved();
  return { free: available, reserved: held, target, gap: Math.max(0, target + held - available) };
};
export function nextBatch() {
  if (!existsSync(lastBatch)) return 0;
  const time = Date.parse(read(lastBatch));
  if (!Number.isFinite(time)) throw new Error("Invalid last batch timestamp; check Room state.");
  return time + day;
}
export function paused() {
  if (!existsSync(pausePath)) return 0;
  const until = Number(read(pausePath));
  if (!Number.isSafeInteger(until)) throw new Error("Invalid pause time");
  return until > Date.now() ? until : 0;
}
export function pause(ms: number) {
  init();
  if (!ms) { rmSync(pausePath, { force: true }); return "Resumed. Automatic checks continue on schedule."; }
  const until = Date.now() + ms;
  if (!(ms > 0 && Number.isSafeInteger(until) && until < 8.64e15)) throw new Error("Invalid pause length");
  save(pausePath, String(until));
  return `Paused until ${new Date(until).toLocaleString()}. Any current file will finish first.`;
}
function protect(name: string,folder?:Folder) {
  mkdirSync(file("pins"), { recursive: true, mode: 0o700 });
  save(pinPath(name,folder), name);
}
export function pin(path: string, remove = false) {
  const full = resolve(path);
  const folder=folders.find(f=>dirname(full)===source(f));
  const name=basename(full);
  if (!folder || name.startsWith(".") || !(isProject(folder) || valid(name) || (folder==="Downloads" && /\.zip$/i.test(name))))
    throw new Error("Choose a supported direct video, ZIP or project.");
  const key=isProject(folder) ? name+".zip" : name;
  if (remove) rmSync(pinPath(key,folder), { force: true });
  else {
    if (isProject(folder) ? !lstatSync(full).isDirectory() : !lstatSync(full).isFile()) throw new Error("Unexpected file type");
    protect(key,folder);
  }
  return `${remove ? "Unpinned" : "Pinned"} ${JSON.stringify(full)}`;
}

function native(action: string, payload: object = {}, fd?: number,folder:Folder="Downloads") {
  const binary = nativePath();
  const compiled = existsSync(binary);
  const r = spawnSync(compiled ? binary : "/usr/bin/swift", [...(compiled ? [] : [swiftSource]),action,folder], {
    input: JSON.stringify(payload), encoding: "utf8", maxBuffer: 16 * 1024 * 1024,
    stdio: fd === undefined ? "pipe" : ["pipe", "pipe", "pipe", fd],
  });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error((r.stdout || r.stderr || "Transfer interrupted").trim());
  return r.stdout;
}
export function select(files: Item[], daily: boolean) {
  const ordered = files.filter(x => !x.conflict && x.allocated>0).sort((a,b) =>
    a.lastUsed - b.lastUsed || b.bytes - a.bytes || a.name.localeCompare(b.name));
  const items: Item[] = [];
  let bytes = 0;
  for (const item of ordered) {
    if (daily && (items.length >= 3 || bytes + item.bytes > 1e9)) continue;
    items.push(item);
    bytes += item.bytes;
  }
  return { items, bytes, count: items.length, conflicts: files.filter(x=>x.conflict).length,
    potential: ordered.reduce((sum, f) => sum + Math.min(f.allocated, f.bytes), 0),
    id: hash(JSON.stringify(items)).slice(0, 20) };
}
function inventory(route?:BudgetRoute) {
  const rule = route ?? policy.downloads;
  if (!rule) return [];
  const min = Math.max(30 * day, duration(rule.olderThan));
  const now = Date.now();
  const files: Item[] = JSON.parse(native("inventory",{},undefined,route?.folder));
  return files.filter(f => {
    const age = now - f.lastUsed * 1000;
    return valid(f.name) && (route?.files ?? policy.patterns).some(p => f.name.toLowerCase().endsWith(p.slice(1))) &&
      (!route || f.allocated>=route.minimum) &&
      age > min && !rule.skip?.({ name: f.name, ageDays: age / day, pinned: false });
  }).map(f=>route ? {...f,folder:route.folder} : f);
}

export function preview(daily = true) {
  return select(inventory(),daily);
}

function overage(route:BudgetRoute) {
  const row=measure({name:route.budget.name,resources:[route.budget]},Date.now(),performance.now()+15_000).rows[0];
  if (row.kind!=="budget" || !row.items.length) throw new Error("Budget unavailable");
  return Math.max(0,row.used-bytes(route.budget.limit));
}
export function untilLimit(items:Item[],over:number) {
  const selected:Item[]=[];
  for (const item of items) {
    if (over<=0) break;
    selected.push(item);
    over-=item.allocated;
  }
  return selected;
}
export function budgetQueue(route:BudgetRoute) {
  const over=overage(route);
  const candidates=over ? inventory(route) : [];
  const result=select(candidates,false);
  const items=untilLimit(result.items,over);
  return {over,items,conflicts:result.conflicts,
    potential:items.reduce((n,item)=>n+item.allocated,0)};
}
export function automaticRoutes() {
  return policy.routes.filter(r=>r.mode==="automatic");
}
export function extraJobs() {
  const config=rules();
  return (["zips","ableton","cap"] as const).filter(id=>config[id]?.mode==="automatic");
}

// Manual plan IDs and the daily limit are scoped exclusively to Downloads.
export function targetQueue(primary:ReturnType<typeof select>) {
  const items=[...primary.items];
  let conflicts=primary.conflicts;
  const unavailable:string[]=[];
  for (const route of automaticRoutes()) {
    try {
      const next=budgetQueue(route);
      items.push(...next.items);
      conflicts+=next.conflicts;
    } catch { unavailable.push(route.folder); }
  }
  for(const job of extraJobs()){
    const rule=rules()[job]!;
    const folder=job==="zips" ? "ZIPs" : job==="cap" ? "Cap" : "Ableton";
    try {
      const candidates:Item[]=isProject(folder) ? projects(folder,rule.hours) :
        JSON.parse(native("inventory",{},undefined,folder)).filter((i:Item)=>i.allocated>=50e6 &&
          i.lastUsed*1000<Date.now()-rule.hours*3600000).map((i:Item)=>({...i,folder}));
      const batch=select(candidates,false);
      conflicts+=batch.conflicts;
      items.push(...batch.items.slice(0,rule.batch ?? batch.count));
    } catch { unavailable.push(folder); }
  }
  return {items,conflicts,count:items.length,unavailable,
    bytes:items.reduce((sum,item)=>sum+item.bytes,0),
    potential:items.reduce((sum,item)=>sum+Math.min(item.allocated,item.bytes),0)};
}

// Only native inventory can admit a file. These extra metadata checks explain exclusions.
export function inspectQueue() {
  const candidates = inventory();
  const names = new Set(candidates.map(f=>f.name));
  const conflicts = new Set(candidates.filter(f=>f.conflict).map(f=>f.name));
  const age = Math.max(30*day,duration(policy.downloads!.olderThan));
  let recent=0, offline=0, protectedCount=0, nextAgeAt:number|null=null;
  const now=Date.now();
  for (const name of readdirSync(downloads)) {
    if (!valid(name) || names.has(name) || !policy.patterns.some(p=>name.toLowerCase().endsWith(p.slice(1)))) continue;
    const s=lstatSync(join(downloads,name),{throwIfNoEntry:false});
    if (!s?.isFile()) continue;
    if (!s.blocks || !s.size) { offline++; continue; }
    const threshold=Math.max(s.birthtimeMs,s.mtimeMs,s.atimeMs)+age;
    if (threshold>=now) {
      recent++;
      nextAgeAt=Math.min(nextAgeAt ?? Infinity,threshold);
    } else protectedCount++;
  }
  const uncredited = candidates.filter(f=>!f.conflict && !f.allocated).length;
  return { plan:select(candidates,false), conflicts, breakdown:{recent,offline,protectedCount,nextAgeAt,uncredited} };
}

function lines(path: string): string[] {
  return existsSync(path) ? read(path).split("\n").filter(Boolean) : [];
}
export function legacy(line: string): Event[] {
  const row = JSON.parse(line);
  const old = (name: string, bytes: number) => ({ at: row.at ?? row.date, id: hash(row.id + name).slice(0,16), event: "moved", name, bytes });
  if (row.verifiedBytes) return Object.entries<number>(row.verifiedBytes).map(([name, size]) => old(name, size));
  const result: Event[] = [];
  for (const m of String(row.output).matchAll(/^Verified and moved (\d+) bytes → (".*")$/gm)) {
    const path = JSON.parse(m[2]);
    if (dirname(path) === archive && valid(basename(path))) result.push(old(basename(path), Number(m[1])));
  }
  return result;
}
export function history(): Event[] {
  const all = lines(file("moves.jsonl")).flatMap(legacy);
  const latest = new Map(all.map(row => [row.id,row]));
  for (const line of lines(file("events.jsonl"))) {
    const row: Event = JSON.parse(line);
    const zip=row.folder==="ZIPs" || isProject(row.folder);
    const safeName=zip ? basename(row.name)===row.name && !row.name.startsWith(".") &&
      !row.name.includes("\0") && /\.zip$/i.test(row.name) : valid(row.name);
    if (!safeName || (row.folder!==undefined && !folders.includes(row.folder))) throw new Error("Invalid journal entry");
    latest.set(row.id,row);
  }
  return [...latest.values()].reverse().map(e => {
    if (!isProject(e.folder) && e.event === "verified" && !existsSync(join(source(e.folder), e.name)) && existsSync(join(destination(e.folder),e.name)))
      return { ...e, event: "recoverable" };
    return e;
  });
}
export function restore(key: string) {
  return lock("lock", fd => {
    const row = history().find(e => (["moved","released","recoverable"].includes(e.event) ||
      (isProject(e.folder) && e.event==="stored" && e.id===key)) && (key === "last" || e.id === key));
    if (!row) throw new Error("No matching move. See room history.");
    const project=isProject(row.folder);
    const name=project ? row.name.slice(0,-4) : row.name;
    if (existsSync(join(source(row.folder),name))) throw new Error("Original folder already contains that name.");
    if (free() - reserved() < (project ? 2*row.bytes+1e9 : row.bytes)) throw new Error("Not enough free space to restore");
    const staged=project && join(stage(row.folder!),row.name);
    protect(row.name,row.folder);
    if (!staged || !existsSync(staged))
      native("restore", { ...row, item: { ...row, identity: "", conflict: false, lastUsed: 0, allocated: 0 } }, fd,row.folder);
    if (project) {
      projectAction("restore",row.folder!,{item:row,id:row.id,hash:row.hash});
      recordProject(row,"restored");
    }
    recordSpace(free());
    return `Restored and pinned ${location(row.folder).from}/${JSON.stringify(name)}. The cloud copy is still available.`;
  });
}

export type Snapshot = ReturnType<typeof metrics> & {
  at: string; outcome: "ready" | "working" | "idle" | "blocked" | "permission_needed" | "paused" | "preview";
  note: string; before: number; completed: number; transferred: number; released: number;
  potential?: number; conflicts?: number; count?: number; current?: string; pid?: number;
  transfer?: { id: string; bytes: number; folder?:Folder };
  multiple?:boolean;
};
export function snapshot(): Snapshot | undefined {
  if (!existsSync(progress)) return;
  const result: Snapshot = JSON.parse(read(progress));
  if (result.outcome === "working" && result.pid) {
    try { process.kill(result.pid,0); }
    catch { result.outcome = "blocked"; result.note = "Interrupted. Review room history before retrying."; }
  }
  return result;
}

export function decide(mode: Mode, gap: number, pausedUntil: number, next: number, now: number) {
  if (gap <= 0) return "ready";
  if (pausedUntil > now) return "paused";
  if (mode === "monitor") return "permission_needed";
  if (mode === "daily" && next > now) return "daily_limit";
  return "work";
}

export function run(mode: Mode, target: number, options: { automatic?: boolean; id?: string; dry?: boolean } = {}): Snapshot {
  const manual = !!options.id;
  const base = metrics(target);
  const out: Snapshot = { ...base, at: new Date().toISOString(), outcome: "working", note: "",
    before: base.free, completed: 0, transferred: 0, released: 0 };
  let published = false;
  const report = (outcome: Snapshot["outcome"], note: string) => {
    Object.assign(out, metrics(target), { at: new Date().toISOString(), outcome, note });
    if (!options.dry && out.pid && (options.automatic || published || outcome === "working")) {
      save(progress, JSON.stringify(out));
      if (outcome!=="working" || !out.current || !published) recordSpace(out.free);
      published = true;
    }
    return out;
  };
  if (!manual && !base.gap) {
    if (options.automatic) return lock("lock", () => { out.pid = process.pid; return report("ready","Target met"); });
    return report("ready","Target met");
  }
  return lock("lock", fd => {
    out.pid = process.pid;
    let dailyStarted = false;
    try {
      const primary = preview(manual || mode === "daily");
      const multiple=!manual && mode==="target" && (automaticRoutes().length>0 || extraJobs().length>0);
      const plan = multiple ? targetQueue(primary) : {...primary,unavailable:[]};
      if (multiple) out.multiple=true;
      Object.assign(out, { count: plan.count, potential: plan.potential, conflicts: plan.conflicts });
      if (manual && options.id !== primary.id) return report("blocked","Plan changed. Review room plan --downloads again.");
      if (options.dry) return report("preview","Read-only estimate");
      const next = mode === "daily" ? nextBatch() : 0;
      const action = decide(mode, manual ? 1 : metrics(target).gap, paused(), next, Date.now());
      if (action === "ready") return report("ready","Target met");
      if (action === "paused") return report("paused",`Paused until ${new Date(paused()).toLocaleString()}`);
      if (action === "permission_needed") return report("permission_needed","Monitor only. Review room plan --downloads.");
      if (action === "daily_limit") return report("blocked",`Next daily batch after ${new Date(next).toLocaleString()}`);
      if (!plan.count && plan.unavailable.length) return report("blocked",`Cannot check: ${plan.unavailable.join(", ")}`);
      if (!plan.count) return report(options.automatic ? "idle" : "blocked",multiple ? "No eligible files in active routes." : "No eligible Downloads videos.");
      if (!manual && !options.automatic && Math.min(plan.bytes,plan.potential) < out.gap)
        return report("blocked","Requested space exceeds eligible files. No files moved.");
      let capacity = quota();
      if (capacity === null) return report("blocked","Unknown iCloud capacity");
      if (manual && capacity < plan.bytes)
        return report("blocked","The reviewed batch exceeds available iCloud capacity. No files moved.");
      if (!manual && !options.automatic && fitQuota(plan.items,capacity,multiple).recoverable < metrics(target).gap)
        return report("blocked","Files that fit in iCloud cannot meet the target. No files moved.");
      let checkedAt = Date.now();
      let tooLarge = 0;
      const satisfied=new Set<Folder>();
      for (const item of plan.items) {
        if (paused()) return report("paused","Paused between files");
        if (!manual && !metrics(target).gap) break;
        if (existsSync(pinPath(item.name,item.folder))) continue;
        if (item.folder==="ZIPs" || isProject(item.folder)) {
          const key=item.folder==="ZIPs" ? "zips" : item.folder==="Cap" ? "cap" : "ableton";
          const current=rules()[key];
          if(current?.mode!=="automatic" || item.lastUsed*1000>=Date.now()-current.hours*3600000) continue;
        } else if (item.folder) {
          const route=automaticRoutes().find(r=>r.folder===item.folder);
          if (!route || satisfied.has(item.folder) || !overage(route)) {
            satisfied.add(item.folder);
            out.potential=Math.max(0,(out.potential ?? 0)-item.allocated);
            continue;
          }
          if (!metrics(target).gap) break;
        }
        if (Date.now() - checkedAt > 60_000) {
          const remaining = quota();
          if (remaining === null) return report("blocked","Unknown iCloud capacity");
          capacity = Math.min(capacity,remaining);
          checkedAt = Date.now();
        }
        if (capacity < item.bytes+(item.folder || multiple ? 10e9 : 0)) {
          if (manual) return report("blocked","Insufficient iCloud space");
          tooLarge++;
          continue;
        }
        if (mode === "daily" && !dailyStarted) {
          save(lastBatch, new Date().toISOString());
          dailyStarted = true;
        }
        const id = randomUUID().slice(0, 13);
        out.current = item.name;
        out.transfer = { id, bytes:item.bytes, folder:item.folder };
        report("working",`Uploading ${gb(item.bytes)} to ${location(item.folder).to}`);
        let uploaded=item.bytes;
        try {
          if(isProject(item.folder)) {
            const folder=item.folder;
            const hours=rules()[folder==="Cap"?"cap":"ableton"]!.hours;
            report("working","Testing a complete restore before upload");
            const {sha}=projectAction("pack",folder,{item,id,hours});
            const packed:Item|undefined=JSON.parse(native("inventory",{},undefined,folder)).find((x:Item)=>x.name===item.name);
            if(!packed || packed.conflict || packed.bytes+10e9>Math.min(capacity,quota()??0) || paused() ||
                free()+packed.allocated>=target+reserved()) throw new Error("Project retained; check staging, quota or target.");
            uploaded=packed.bytes;
            out.transfer.bytes=uploaded;
            report("working",`Uploading verified package to ${location(folder).to}`);
            native("move",{item:packed,id},fd,folder);
            const receipt=history().find(e=>e.id===id);
            if(receipt?.event!=="stored" || receipt.hash!==sha) throw new Error("Cannot verify project upload");
            const current=rules()[folder==="Cap"?"cap":"ableton"];
            if (current?.mode!=="automatic" || current.hours!==hours) throw new Error("Rule changed; project retained.");
            projectAction("finish",folder,{item,id,hash:sha,size:uploaded,target:target+reserved()});
            recordProject(receipt,"released");
          } else native("move", { item, id }, fd,item.folder);
        }
        catch (e) {
          if (String(e).includes("Stopped: File in use")) {
            delete out.current;
            delete out.transfer;
            report("working","Skipping busy file");
            continue;
          }
          if (history().find(event => event.id === id)?.event === "moved") {
            out.transferred += item.bytes;
            return report("blocked",`iCloud has the file; local release unconfirmed. Check room history: ${id}.`);
          }
          throw e;
        }
        capacity -= uploaded;
        out.completed++;
        out.transferred += uploaded;
        out.released += item.allocated;
        out.potential = Math.max(0, (out.potential ?? 0) - Math.min(item.allocated, item.bytes));
        delete out.current;
        delete out.transfer;
        report("working","Rechecking free space");
      }
      if (manual) return out.completed === plan.count ? report("ready","Reviewed batch complete") : report("blocked","Some files are busy or pinned");
      if (!metrics(target).gap) return report("ready","Target met");
      if (plan.unavailable.length) return report("blocked",`Cannot check: ${plan.unavailable.join(", ")}`);
      if (tooLarge) return report("blocked",`${tooLarge} files did not fit the remaining iCloud quota.`);
      if (satisfied.size) return report("idle",`Back within budget: ${[...satisfied].join(", ")}.`);
      if (options.automatic && mode === "target") return report("idle",
        out.completed === plan.count ? "No more eligible files." : "Remaining files are busy or pinned.");
      return report("blocked",mode === "daily" ? "Daily batch finished; target not met." : "No more eligible videos. Review room plan --macbook.");
    } catch (error) { return report("blocked",String(error)); }
    finally { if (dailyStarted) save(lastBatch, new Date().toISOString()); }
  });
}
