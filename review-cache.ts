import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { file, hash, init, read, save } from "./storage.ts";
import type { RecoverySummary } from "./recovery.ts";
import type { Review } from "./examples/next.run.ts";

type Display = {kind:"recovery"; data:RecoverySummary} | {kind:"sample"; data:Review};
const path=file("display-review.json");
const root=fileURLToPath(new URL(".",import.meta.url));

function valid(display:Display) {
  const data=display.data;
  if (!Number.isSafeInteger(data?.at) || data.at<=0 || data.at>Date.now()) return false;
  if (display.kind==="sample") {
    const {monitors,files}=display.data;
    return [monitors,files].every(list=>Array.isArray(list) && list.every(row=>typeof row?.name==="string"));
  }
  const {batches,available,projected,target,upload}=display.data;
  return [available,projected,target,upload].every(Number.isFinite) &&
    Array.isArray(batches) && batches.every(b=>b && !("selected" in b) &&
      [b.id,b.name,b.action,b.review,b.destination ?? ""].every(s=>typeof s==="string") &&
      Number.isSafeInteger(b.count) && Number.isFinite(b.potential));
}

// Read only source text. In particular, starting the dashboard must not execute
// the user's review module or inspect any of the folders in its plan.
export function reviewKey(local:boolean) {
  try {
    const files=local ? ["recovery.local.ts","recovery.ts","recovery.py",
      ...readdirSync(root+"examples",{withFileTypes:true})
        .filter(e=>e.isFile() && e.name.endsWith(".ts")).map(e=>"examples/"+e.name).sort()]
      : ["examples/next.run.ts"];
    return hash(JSON.stringify([root,...files.map(name=>[name,hash(read(root+name))])]));
  } catch { return undefined; }
}

export function savedReview(local:boolean):Display|undefined {
  try {
    const key=reviewKey(local);
    const record=JSON.parse(read(path));
    if (!key || record.key!==key || record.kind!==(local ? "recovery" : "sample")) return;
    if (valid(record)) return record;
  } catch { return undefined; }
}

export function saveReview(key:string|undefined, display:Display) {
  try {
    if (!key || key!==reviewKey(display.kind==="recovery")) return;
    if (!valid(display)) return;
    init();
    save(path,JSON.stringify({key,...display}));
  } catch { /* The foreground result is still useful without a writable cache. */ }
}
