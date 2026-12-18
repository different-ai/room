import { appendFileSync, constants, existsSync, readdirSync, unlinkSync } from "node:fs";
import { file, init, read } from "./storage.ts";

export const hour=3600_000, day=24*hour;
export type Reading={at:number; free:number};
export type Cleanup={at:number; kind:"temp"|"browser"|"whisper"|"diffusion"|"colima"; items:number; private:number};
export type Action={at:number; type:"clean"|"archive"|"restore"|"compact"; source:string; count:number; bytes:number};
export type Ledger={points:Reading[];actions:Action[]};
const sources={temp:"OpenCode temp",browser:"Test browser caches",whisper:"Whisper",diffusion:"DiffusionBee",colima:"Colima disk"};
const folders=["Downloads","Desktop","Movies","ZIPs","Cap","Ableton"];
const valid=(n:unknown):n is number=>Number.isSafeInteger(n) && (n as number)>=0;
const filename=(at:number)=>`space-${new Date(at).toISOString().slice(0,10)}.jsonl`;

// One append per observation. Display history is independent of the
// transfer journal and never decides whether a file can be released.
export function recordSpace(free:number,at=Date.now(),cleanup?:Cleanup) {
  try {
    if (!valid(free) || !valid(at)) return;
    const name=filename(at), path=file(name);
    if (!existsSync(path)) {
      init();
      const oldest=filename(at-30*day);
      for(const entry of readdirSync(file(".")))
        if(/^space-\d{4}-\d\d-\d\d\.jsonl$/.test(entry) && entry<oldest) unlinkSync(file(entry));
    }
    const row=cleanup ? {at,free,kind:cleanup.kind,items:cleanup.items,private:cleanup.private} : {at,free};
    appendFileSync(path,JSON.stringify(row)+"\n",{mode:0o600,
      flag:constants.O_WRONLY|constants.O_CREAT|constants.O_APPEND|constants.O_NOFOLLOW});
  } catch { /* A read-only state folder can still display the current reading. */ }
}

export function collect(lines:Iterable<string>,events:Iterable<string>,now:number):Ledger {
  const samples=new Map<number,number>(), actions:Action[]=[];
  const seen=new Set<string>();
  const within=(at:number)=>valid(at) && at>=now-30*day && at<=now;
  for(const line of lines) {
    try {
      const r=JSON.parse(line);
      if (!within(r.at)) continue;
      if (valid(r.free)) samples.set(r.at,r.free);
      const id=`${r.at}:${r.kind}`;
      if(r.applied===false || typeof r.kind!=="string" || !Object.hasOwn(sources,r.kind) ||
          !valid(r.private) || !valid(r.items) || !r.items || seen.has(id)) continue;
      seen.add(id);
      actions.push({at:r.at,type:r.kind==="colima"?"compact":"clean",source:sources[r.kind as Cleanup["kind"]],
        count:r.items,bytes:r.private});
    } catch { /* Ignore an interrupted line, not the rest of the day. */ }
  }
  // Read the original journal, not the latest event per ID. A restore is
  // its own action and must not erase the earlier verified offload.
  for(const line of events) {
    try {
      const e=JSON.parse(line),at=Date.parse(e.at);
      const folder=e.folder??"Downloads",id=`${e.id}:${e.event}`;
      if(typeof e.at!=="string" || !within(at) || !e.id || seen.has(id) || !valid(e.bytes) || !folders.includes(folder) ||
          !["released","restored"].includes(e.event)) continue;
      seen.add(id);
      actions.push({at,type:e.event==="released"?"archive":"restore",
        source:folder==="ZIPs"?"Downloads ZIPs":folder,count:1,bytes:e.bytes});
    } catch { /* A later refresh can pick up a partial journal write. */ }
  }
  return {points:[...samples].map(([at,free])=>({at,free})).sort((a,b)=>a.at-b.at),
    actions:actions.sort((a,b)=>a.at-b.at)};
}

export function readLedger(now=Date.now()):Ledger {
  const lines:string[]=[];
  for(let i=0;i<=30;i++) {
    try { for(const line of read(file(filename(now-i*day))).split("\n")) if(line) lines.push(line); }
    catch { /* No reading for this day. */ }
  }
  // Older versions kept only the most recent nonempty receipt per rule.
  for(const id of Object.keys(sources)) {
    try { lines.push(read(file(`cleanup-${id}.json`))); } catch { /* No prior cleanup. */ }
  }
  let journal="";
  try { journal=read(file("events.jsonl")); } catch { /* No archived items yet. */ }
  return collect(lines,journal.split("\n").filter(Boolean),now);
}
