import { existsSync } from "node:fs";
import { join } from "node:path";
import { file, hash, lock, read, save } from "./storage.ts";

export const jobs = {
  browser:["Test browser caches",48,"Delete four generated caches in closed, untracked test profiles"],
  temp:["OpenCode temp",72,"Delete only inactive scratch folders with disposable logs, caches or build artifacts"],
  whisper:["Whisper",720,"Remove matching small, small.en and tiny.en downloads after checksum verification"],
  diffusion:["DiffusionBee",720,"Remove verified SD 1.5 and inpainting downloads while closed"],
  zips:["Downloads ZIPs",720,"Archive direct ZIPs ≥ 50 MB to iCloud Drive/Room/ZIPs"],
  ableton:["Ableton recordings",720,"Archive complete unused Temp Projects ≥ 50 MB to iCloud Drive/Room/Ableton"],
  cap:["Cap projects",720,"Archive complete closed .cap projects ≥ 50 MB to iCloud Drive/Room/Cap"],
} as const;
export type Job=keyof typeof jobs;
export type Settings={mode:"review"|"automatic"; hours:number; batch?:number; repo?:string};
type Rules=Partial<Record<Job,Settings>>;
const path=join(import.meta.dirname,"management.local.json");
export function validateRules(config:Rules) {
  if(!config || typeof config!=="object" || Array.isArray(config)) throw new Error("Expected management rules");
  for(const [id,r] of Object.entries(config)){
    if (!Object.hasOwn(jobs,id) || !r || !["review","automatic"].includes(r.mode) ||
        !Number.isSafeInteger(r.hours) || r.hours<jobs[id as Job][1] ||
        (r.batch!==undefined && (!Number.isSafeInteger(r.batch) || r.batch<1 || r.batch>200)) ||
        (id==="browser" && (typeof r.repo!=="string" || !r.repo.startsWith("~/") || r.repo.split("/").includes("..") || /[\x00-\x1f]/.test(r.repo))) ||
        Object.keys(r).some(k=>!["mode","hours","batch",...(id==="browser"?["repo"]:[])].includes(k)))
      throw new Error(`Invalid management rule: ${id}`);
  }
  return config;
}
export function rules():Rules {
  return existsSync(path) ? validateRules(JSON.parse(read(path))) : {};
}
export function toggle(id:Job,expected:string) {
  lock("approval.lock",()=>{
    const config=rules(), r=config[id];
    if(!r || hash(JSON.stringify(r))!==expected) throw new Error("Rule changed. Reopen Room.");
    r.mode=r.mode==="review" ? "automatic" : "review";
    save(path,JSON.stringify(config,null,2)+"\n");
  });
}
export function results(prefix="result") {
  return Object.fromEntries((Object.keys(jobs) as Job[]).map(id=>{
    try { return [id,JSON.parse(read(file(`${prefix}-${id}.json`)))]; } catch { return [id,null]; }
  }));
}
