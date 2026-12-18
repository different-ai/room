import { execFileSync } from "node:child_process";

export function quota() {
  try {
    const text = execFileSync("/usr/bin/brctl", ["quota"], {
      encoding: "utf8", timeout: 15000, stdio: ["ignore","pipe","pipe"],
    });
    const amount = Number(text.match(/^(\d+) bytes of quota remaining in personal account/m)?.[1]);
    return Number.isSafeInteger(amount) && amount >= 0 ? amount : null;
  } catch { return null; }
}

// Walk the same oldest-first queue as the uploader. A small file can still
// fit after a larger one was skipped. Quota is charged in logical bytes.
export function fitQuota(items: readonly { bytes: number; allocated: number; folder?:string }[], cloud: number, reserve=false) {
  let available = cloud, recoverable = 0, skipped = 0;
  for (const item of items) {
    if (item.bytes + (reserve || item.folder && item.folder!=="Downloads" ? 10e9 : 0) > available) { skipped++; continue; }
    available -= item.bytes;
    recoverable += Math.min(item.bytes, item.allocated);
  }
  return { recoverable, skipped };
}

// Upper bound on progress toward the goal. APFS may share blocks.
export function capacity(gap: number, candidates: number | null, cloud: number | null, fitting?: number) {
  if (gap === 0) return { maximum: 0, residual: 0, bound: "Target met" };
  if (candidates === 0) return { maximum: 0, residual: gap, bound: "Eligible files" };
  if (cloud === null || candidates === null)
    return { maximum: null, residual: null, bound: cloud === null ? "Quota unknown" : "Inventory unknown" };
  const maximum = Math.min(gap, candidates, cloud, fitting ?? Infinity);
  return { maximum, residual: gap - maximum, bound: maximum === gap ? "Free-space target" :
    maximum === candidates ? "Eligible files" : "iCloud capacity" };
}
