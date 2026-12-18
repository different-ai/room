import { execFileSync } from "node:child_process";
import { lstatSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { dirname, extname, resolve } from "node:path";
import { bytes, duration } from "./room.ts";
import { free, gb, reserved } from "./storage.ts";
import { quota } from "./quota.ts";
import { reviewKey, saveReview } from "./review-cache.ts";

type Step = {
  id:string; name:string; after:Parameters<typeof duration>[0];
  minimum?:Parameters<typeof bytes>[0]; review:string;
} & (
  | {kind:"file"|"package"; root:string; pattern:string; to:`Room/${string}`; discover?:true; omit?:string[]}
  | {kind:"testCaches"; repo:string; parts:readonly string[]}
  | {kind:"reinstall"; paths:readonly string[]}
);
export type Recovery = { keepFree:number; cloudReserve:Parameters<typeof bytes>[0]; steps:readonly Step[] };
type Item = {path:string; private:number; logical:number; parts:string[]};
type Scan = {items:Item[]; excluded:Record<string,number>; unavailable?:boolean; uncredited?:number; groups?:Record<string,number>};
const local = new URL("./recovery.local.ts",import.meta.url);
export const hasRecovery = lstatSync(local,{throwIfNoEntry:false})?.isFile() ?? false;
async function localPlan():Promise<Recovery> {
  if (!hasRecovery) throw new Error("No recovery.local.ts in this Room checkout.");
  const {recovery} = await import(local.href);
  return recovery;
}
export async function reviewLocal(args:string[]) {
  const key=reviewKey(true);
  reviewRecovery(await localPlan(),args,summary=>saveReview(key,{kind:"recovery",data:summary}));
}
const clean = (s:string) => s.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,"?");

export function project(config:Recovery, scans:Record<string,Scan>, available:number, held:number, cloud:number|null, snapshots:number|null=null) {
  let remaining=cloud===null ? 0 : Math.max(0,cloud-bytes(config.cloudReserve));
  let projected=available;
  const target=config.keepFree+held;
  const batches=config.steps.map(step=>{
    const scan=scans[step.id];
    let potential=0, upload=0, noQuota=0;
    const selected:Item[]=[];
    for (const item of scan.items) {
      if ("to" in step) {
        if (item.logical>remaining) { noQuota++; continue; }
        remaining-=item.logical;
        upload+=item.logical;
      }
      selected.push(item);
      potential+=item.private;
    }
    projected+=potential;
    const groups = new Map<string,{pattern:string;count:number;potential:number;uncredited:number}>();
    if ("to" in step && step.discover) {
      for (const [ext,uncredited] of Object.entries(scan.groups ?? {}))
        groups.set(ext,{pattern:`*${ext}`,count:0,potential:0,uncredited});
      for (const item of selected) {
        const ext=extname(item.path).toLowerCase();
        const group=groups.get(ext) ?? {pattern:`*${ext}`,count:0,potential:0,uncredited:0};
        group.count++;
        group.potential+=item.private;
        groups.set(ext,group);
      }
    }
    return {id:step.id,name:step.name,action:"to" in step ? "Archive manually" : step.kind==="testCaches" ? "Review caches" : "Review reinstall",
      uncredited:scan.uncredited ?? 0, groups:[...groups.values()].sort((a,b)=>b.potential-a.potential || b.uncredited-a.uncredited),
      destination:"to" in step ? `iCloud Drive/${step.to}` : undefined, review:step.review,
      count:selected.length,potential,upload,projected,noQuota,excluded:scan.excluded,unavailable:!!scan.unavailable,selected};
  });
  return {mode:"review only",at:Date.now(),available,held,target,cloud,snapshots,projected,shortfall:Math.max(0,target-projected),
    upload:batches.reduce((sum,b)=>sum+b.upload,0),batches};
}

function summarize(plan:ReturnType<typeof project>) {
  return {...plan,batches:plan.batches.map(({selected,...batch})=>batch)};
}
export type RecoverySummary = ReturnType<typeof summarize>;

function measure(config:Recovery) {
  const seen=new Set<string>();
  const rules=config.steps.map(s=>{
    if (!/^[a-z][a-z0-9-]*$/.test(s.id) || seen.has(s.id)) throw new Error("Invalid or duplicate batch ID");
    if (s.kind==="testCaches" && (!s.parts.length || s.parts.some(p=>!["Default/Cache","Default/Code Cache","optimization_guide_model_store","component_crx_cache"].includes(p))))
      throw new Error("Choose only supported test cache folders");
    seen.add(s.id);
    const hours=duration(s.after)/3600000;
    if (hours<(s.kind==="testCaches" ? 48 : 720)) throw new Error("Age below protection floor");
    return {...s,hours,minimum:s.minimum ? bytes(s.minimum) : 1};
  });
  const input=JSON.stringify(rules);
  const data=execFileSync("/usr/bin/python3",[fileURLToPath(new URL("./recovery.py",import.meta.url))],
    {input,encoding:"utf8",timeout:240_000,maxBuffer:16*1024*1024,stdio:["pipe","pipe","pipe"]});
  const {scans,snapshots}=JSON.parse(data);
  return project(config,scans,free(),reserved(),quota(),snapshots);
}

type AdditionalRoute = {folder:string;files:readonly string[]};
export function discoveryPlan(config:Recovery, livePatterns:readonly string[],routes:AdditionalRoute[]=[]):Recovery {
  const absolute=(root:string)=>resolve(root.replace(/^~\//,homedir()+"/"));
  const extra:Step[]=["Downloads","Desktop","Movies","Documents","Music","Pictures"].map(folder=>{
    const root=`~/${folder}`;
    const omit=folder==="Downloads" ? [...livePatterns] : [];
    for (const route of routes) if (route.folder===folder) omit.push(...route.files);
    // A wider search must not re-admit a conflict, pin or stricter age/size exclusion.
    for (const s of config.steps)
      if (s.kind==="file" && absolute(s.root)===absolute(root)) omit.push(s.pattern);
    return {id:`discover-${folder.toLowerCase()}`,name:root,kind:"file",root,pattern:"*",omit,discover:true,
      after:"30d",minimum:"1 MB",to:`Room/${folder}`,review:"Check references and restore before archiving."};
  });
  return {...config,steps:[...config.steps,...extra]};
}

export async function discover(keepFree:number, patterns:readonly string[], includeReview:boolean, json:boolean,routes:AdditionalRoute[]=[]) {
  const base:Recovery=includeReview ? await localPlan() : {keepFree,cloudReserve:"10 GB",steps:[]};
  const config=discoveryPlan({...base,keepFree},patterns,routes);
  const report=summarize(measure(config));
  const extra=report.batches.slice(base.steps.length);
  const candidates=extra.flatMap(b=>b.groups.map(g=>({source:b.name,...g})))
    .sort((a,b)=>b.potential-a.potential || b.uncredited-a.uncredited);
  const additional=extra.reduce((sum,b)=>sum+b.potential,0);
  if (json) { console.log(JSON.stringify({...report,includeReview,additional,candidates},null,2)); return; }
  console.log(`Room · discovery only · ${gb(report.available)} free · ${gb(report.target)} goal`);
  console.log(`New groups: ${gb(additional)} private · ${includeReview ? "including existing review" : "discovery alone"}: ${gb(report.projected)} projected free · ${gb(report.shortfall)} short`);
  if (report.cloud===null) console.log("iCloud quota unknown · uploads excluded");
  for (const b of report.batches) {
    if (b.unavailable) console.log(`${clean(b.name)}: unavailable`);
    if (b.noQuota) console.log(`${clean(b.name)}: ${b.noQuota} items did not fit iCloud quota`);
  }
  console.log(`APFS snapshots: ${report.snapshots ?? "unknown"} · uncredited allocations have no confirmed private bytes.`);
  if (candidates.length) console.table(candidates.slice(0,15).map(g=>({source:g.source,files:g.pattern,
    items:g.count,private:gb(g.potential),uncredited:gb(g.uncredited)})));
  else console.log("No additional groups identified.");
  console.log("Direct files only · older than 30 days · 1 MB minimum · no actions queued.");
}

export function reviewRecovery(config:Recovery,args=process.argv.slice(2),onMeasured?:(summary:RecoverySummary)=>void) {
  const [option,id,index]=args;
  const step=config.steps.find(s=>s.id===id);
  const detail=option==="--list" || option==="--reveal";
  if (args.length && !(args.length===1 && ["--json","--preview"].includes(option)) &&
      !(detail && step && (args.length===2 || (option==="--reveal" && args.length===3 && /^[1-9]\d*$/.test(index)))))
    throw new Error("Use --preview, --json, --list <batch> or --reveal <batch> [rank]. No apply mode.");
  const plan=measure(config);
  const summary=summarize(plan);
  onMeasured?.(summary);
  if (option==="--json") { console.log(JSON.stringify(summary,null,2)); return; }
  if (detail) {
    const batch=plan.batches.find(b=>b.id===id)!;
    console.log(`${batch.name} · ${batch.count} candidates · ${gb(batch.potential)} private`);
    console.log(batch.review);
    if (batch.destination) console.log(`Destination for review: ${batch.destination}`);
    if (batch.unavailable) throw new Error("Source unavailable");
    if (option==="--list") {
      for (const [i,item] of batch.selected.entries()) {
        console.log(`${i+1}. ${gb(item.private)}  ${clean(item.path.replace(homedir(),"~"))}`);
        for (const part of item.parts) console.log(`    ${clean(part.slice(item.path.length+1))}`);
      }
      return;
    }
    const items=index ? [batch.selected[Number(index)-1]] : batch.selected;
    if (!items.length || !items[0]) throw new Error("No matching selection; rescan with --list");
    const paths=items.flatMap(item=>item.parts.length ? item.parts : [item.path]);
    if (!index && new Set(paths.map(dirname)).size>1) throw new Error("Multiple locations. Specify one rank from --list.");
    // Finder reveals candidates; the user decides whether to act in the appropriate app.
    execFileSync("/usr/bin/open",["-R",...paths]);
    return;
  }
  console.log(`Room · recovery review only\n${gb(plan.available)} free · ${gb(plan.target)} goal including reservations · iCloud ${plan.cloud===null ? "unknown" : gb(plan.cloud)} available`);
  console.table(summary.batches.map(b=>({batch:b.id,review:b.action,items:b.unavailable ? "unknown" : b.count,
    potential:b.unavailable ? "unknown" : gb(b.potential),uncredited:gb(b.uncredited),"free after":gb(b.projected),"quota skips":b.noQuota})));
  console.log(`APFS snapshots: ${plan.snapshots ?? "unknown"} · uncredited allocations have no confirmed private bytes.`);
  console.log(`Conditional forecast: ${gb(plan.projected)} free · ${gb(plan.upload)} to upload · ${plan.shortfall ? gb(plan.shortfall)+" short" : gb(plan.projected-plan.target)+" above target"}`);
  console.log("Manual batches only. Recheck after each batch and stop at the goal. Live archive rules are separate.");
  console.log("Use --list <batch> for paths or --reveal <batch> [rank] to select in Finder.");
}
