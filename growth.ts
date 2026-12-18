import { file, hash, read, save } from "./storage.ts";

type Reading = { source?:string; measuredAt?:number; used?:number; error?:string };
type Point = { at:number; used:number };
type History = Record<string,Point[]>;
const hour = 3600_000;
const path = file("growth.json");

// A bucket keeps its first measurement. The latest reading stays in budgets.json.
// Match the selector, not its display label, so changing paths resets the baseline.
export function sample(history:History, rows:Reading[], now:number):History {
  const next:History = {};
  for (const [key,points] of Object.entries(history)) {
    const recent = points.filter(p => p.at >= now-168*hour && p.at <= now);
    if (recent.length) next[key] = recent;
  }
  for (const {source,measuredAt:at,used,error} of rows) {
    if (error || !source || !at || used == null || at < now-168*hour || at > now) continue;
    const points = next[hash(source)] ??= [];
    if (Math.floor((points.at(-1)?.at ?? -hour)/hour) < Math.floor(at/hour)) points.push({at,used});
  }
  return next;
}

export function growth(history:History, row:Reading) {
  const {source,measuredAt:at,used,error} = row;
  if (error || !source || !at || used == null) return null;
  const points = history[hash(source)]?.filter(p => p.at >= at-168*hour && p.at < at);
  if (!points?.length) return null;
  const first = points[0];
  let increases = 0, previous = first.used;
  for (const point of [...points.slice(1), {at,used}]) {
    if (point.used > previous) increases++;
    previous = point.used;
  }
  return {from:first.at, to:at, delta:used-first.used, intervals:points.length, increases};
}

export function readGrowth():History {
  try {
    const data = JSON.parse(read(path));
    if (data && Object.values(data).every(points => Array.isArray(points) &&
      points.every(p => Number.isSafeInteger(p?.at) && Number.isSafeInteger(p?.used)))) return data;
  } catch { /* No history yet. */ }
  return {};
}
export function recordGrowth(rows:Reading[]) {
  save(path,JSON.stringify(sample(readGrowth(),rows,Date.now())));
}
