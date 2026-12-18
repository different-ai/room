import { spawnSync } from "node:child_process";
import { fitQuota, quota } from "./quota.ts";
import { existsSync, lstatSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { swiftSource, nativePath } from "./native.ts";
import { randomUUID } from "node:crypto";
import policy from "./config.ts";
import { duration } from "./room.ts";
import { file, free, gb, hash, init, lock, read, reserved, save } from "./storage.ts";

export type Mode = "monitor" | "daily" | "target";
export type Item = { name: string; bytes: number; allocated: number; lastUsed: number; identity: string; conflict: boolean };
export type Event = { at: string; id: string; event: string; name: string; bytes: number; hash?: string };
const downloads = join(homedir(), "Downloads");
const archive = join(homedir(), "Library/Mobile Documents/com~apple~CloudDocs/Room/Downloads");
const day = 86400000;
const lastBatch = file("last-batch");
const pausePath = file("paused-until");
const progress = file("progress.json");
const pinPath = (name: string) => file("pins/" + hash(name));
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
function protect(name: string) {
  mkdirSync(file("pins"), { recursive: true, mode: 0o700 });
  save(pinPath(name), name);
}
export function pin(path: string, remove = false) {
  const full = resolve(path);
  if (dirname(full) !== downloads || !valid(basename(full))) throw new Error("Use a direct Downloads video path.");
  if (remove) rmSync(pinPath(basename(full)), { force: true });
  else {
    if (!lstatSync(full).isFile()) throw new Error("Choose a regular file");
    protect(basename(full));
  }
  return `${remove ? "Unpinned" : "Pinned"} ${JSON.stringify(full)}`;
}

function native(action: string, payload: object = {}, fd?: number) {
  const binary = nativePath();
  const compiled = existsSync(binary);
  const r = spawnSync(compiled ? binary : "/usr/bin/swift", compiled ? [action] : [swiftSource, action], {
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
function inventory() {
  const rule = policy.downloads;
  if (!rule) return [];
  const min = Math.max(30 * day, duration(rule.olderThan));
  const now = Date.now();
  const files: Item[] = JSON.parse(native("inventory"));
  return files.filter(f => {
    const age = now - f.lastUsed * 1000;
    return valid(f.name) && policy.patterns.some(p => f.name.toLowerCase().endsWith(p.slice(1))) &&
      age > min && !rule.skip?.({ name: f.name, ageDays: age / day, pinned: false });
  });
}

export function preview(daily = true) {
  return select(inventory(),daily);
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
    if (!valid(row.name)) throw new Error("Invalid journal entry");
    latest.set(row.id,row);
  }
  return [...latest.values()].reverse().map(e => {
    if (e.event === "verified" && !existsSync(join(downloads, e.name)) && existsSync(join(archive,e.name)))
      return { ...e, event: "recoverable" };
    return e;
  });
}
export function restore(key: string) {
  return lock("lock", fd => {
    const row = history().find(e => ["moved","released","recoverable"].includes(e.event) && (key === "last" || e.id === key));
    if (!row || !valid(row.name)) throw new Error("No matching move. See room history.");
    if (existsSync(join(downloads, row.name))) throw new Error("Downloads already contains that name.");
    if (free() - reserved() < row.bytes) throw new Error("Not enough free space to restore");
    protect(row.name);
    native("restore", { ...row, item: { ...row, identity: "", conflict: false, lastUsed: 0, allocated: 0 } }, fd);
    return `Restored and pinned ~/Downloads/${JSON.stringify(row.name)}. The cloud copy is still available.`;
  });
}

export type Snapshot = ReturnType<typeof metrics> & {
  at: string; outcome: "ready" | "working" | "idle" | "blocked" | "permission_needed" | "paused" | "preview";
  note: string; before: number; completed: number; transferred: number; released: number;
  potential?: number; conflicts?: number; count?: number; current?: string; pid?: number;
  transfer?: { id: string; bytes: number };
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
      const plan = preview(manual || mode === "daily");
      Object.assign(out, { count: plan.count, potential: plan.potential, conflicts: plan.conflicts });
      if (manual && options.id !== plan.id) return report("blocked","Plan changed. Review room plan --downloads again.");
      if (options.dry) return report("preview","Read-only estimate");
      const next = mode === "daily" ? nextBatch() : 0;
      const action = decide(mode, manual ? 1 : metrics(target).gap, paused(), next, Date.now());
      if (action === "ready") return report("ready","Target met");
      if (action === "paused") return report("paused",`Paused until ${new Date(paused()).toLocaleString()}`);
      if (action === "permission_needed") return report("permission_needed","Monitor only. Review room plan --downloads.");
      if (action === "daily_limit") return report("blocked",`Next daily batch after ${new Date(next).toLocaleString()}`);
      if (!plan.count) return report(options.automatic ? "idle" : "blocked","No eligible Downloads videos.");
      if (!manual && !options.automatic && Math.min(plan.bytes,plan.potential) < out.gap)
        return report("blocked","Requested space exceeds eligible files. No files moved.");
      let capacity = quota();
      if (capacity === null) return report("blocked","Unknown iCloud capacity");
      if (manual && capacity < plan.bytes)
        return report("blocked","The reviewed batch exceeds available iCloud capacity. No files moved.");
      if (!manual && !options.automatic && fitQuota(plan.items,capacity).recoverable < metrics(target).gap)
        return report("blocked","Files that fit in iCloud cannot meet the target. No files moved.");
      let checkedAt = Date.now();
      let tooLarge = 0;
      for (const item of plan.items) {
        if (paused()) return report("paused","Paused between files");
        if (!manual && !metrics(target).gap) break;
        if (existsSync(pinPath(item.name))) continue;
        if (Date.now() - checkedAt > 60_000) {
          const remaining = quota();
          if (remaining === null) return report("blocked","Unknown iCloud capacity");
          capacity = Math.min(capacity,remaining);
          checkedAt = Date.now();
        }
        if (capacity < item.bytes) {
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
        out.transfer = { id, bytes:item.bytes };
        report("working",`Uploading ${gb(item.bytes)} to iCloud Drive/Room/Downloads`);
        try { native("move", { item, id }, fd); }
        catch (e) {
          if (String(e).includes("Stopped: File in use")) {
            delete out.current;
            delete out.transfer;
            report("working","Skipping busy video");
            continue;
          }
          if (history().find(event => event.id === id)?.event === "moved") {
            out.transferred += item.bytes;
            return report("blocked",`Moved; release not confirmed. See room history. ${e}`);
          }
          throw e;
        }
        capacity -= item.bytes;
        out.completed++;
        out.transferred += item.bytes;
        out.released += item.allocated;
        out.potential = Math.max(0, (out.potential ?? 0) - Math.min(item.allocated, item.bytes));
        delete out.current;
        delete out.transfer;
        report("working","Rechecking free space");
      }
      if (manual) return out.completed === plan.count ? report("ready","Reviewed batch complete") : report("blocked","Some files are busy or pinned");
      if (!metrics(target).gap) return report("ready","Target met");
      if (tooLarge) return report("blocked",`${tooLarge} files did not fit the remaining iCloud quota.`);
      if (options.automatic && mode === "target") return report("idle",
        out.completed === plan.count ? "No more eligible videos." : "Remaining videos are busy or pinned.");
      return report("blocked",mode === "daily" ? "Daily batch finished; target not met." : "No more eligible videos. Review room plan --macbook.");
    } catch (error) { return report("blocked",String(error)); }
    finally { if (dailyStarted) save(lastBatch, new Date().toISOString()); }
  });
}
