import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { activity, recent, type State } from './audit.ts';
import { transferStage } from './overview.ts';
import { location, responseText } from './actions.ts';
import policy from './config.ts';
import { bytes } from './room.ts';
import { inspect } from './service.ts';
import { day, readLedger, type Ledger } from './space-log.ts';
import { gb } from './storage.ts';

const mb = (n:number) => Math.round(n / 1e6);
const bins = 168;
const root = fileURLToPath(new URL('.',import.meta.url));

// Keep missing hours empty. A receipt marks work, not a change to the free-space curve.
export function week(ledger:Ledger, now:number, free:number) {
  const start = now - 7*day;
  const index = (at:number) => Math.min(bins-1,Math.floor((at-start)*bins/(7*day)));
  const points = Array.from({length:bins},(_,i)=>({
    label:new Date(start+(i+1)*3600000).toLocaleString('en-US',{weekday:'short',hour:'numeric',minute:'2-digit'}),
    value:0, known:false, event:''
  }));
  for(const p of [...ledger.points,{at:now,free}]) {
    if(p.at<start || p.at>now) continue;
    Object.assign(points[index(p.at)],{known:true,value:mb(p.free)});
  }
  const grouped = new Map<number,Map<string,number>>();
  for(const a of ledger.actions) {
    if(a.at<start || a.at>now) continue;
    const i=index(a.at), events=grouped.get(i)??new Map<string,number>();
    const key=`${a.source} · ${{clean:'cleaned',archive:'archived',restore:'restored',compact:'compacted'}[a.type]}`;
    events.set(key,(events.get(key)??0)+a.bytes);
    grouped.set(i,events);
  }
  for(const [i,events] of grouped) points[i].event=[...events].map(([k,n])=>`${k} ${gb(n)}`).join('   /   ');
  return points;
}

export function live(s:State, ledger:Ledger, now=Date.now()) {
  const r=s.latest, moving=r?.outcome==='working' && r.current && r.transfer;
  const folders=policy.stack.resources.flatMap(rule=>{
    if(rule.kind!=='budget') return [];
    const b=s.budgets.find(b=>b.name===rule.name && b.source===JSON.stringify(rule.from));
    const action=responseText(rule.onOver,rule.from.pattern,s.mode==='target');
    const age=b?.measuredAt ? Math.max(0,Math.floor((now-b.measuredAt)/60000)) : null;
    return [{name:rule.name,used:mb(b?.used??0),limit:mb(bytes(rule.limit)),known:b?.used!=null,
      stamp:[b?.error,age===null?'Awaiting measurement':age===0?'Just measured':`${age} min ago`].filter(Boolean).join(' · '),
      rule:action.label,detail:action.detail}];
  }).sort((a,b)=>Number(b.used>b.limit)-Number(a.used>a.limit)||b.used-a.used);
  const state=moving ? transferStage(moving.id,recent()) : activity(s,s.recoverable);
  const reason=!s.active?'Background checks are off.':s.pausedUntil?'Paused until '+new Date(s.pausedUntil).toLocaleString():
    s.mode==='monitor'?'Monitor only. No automatic transfers.':!s.gap?'Target reached. Room has stopped.':
    state==='Daily limit'?'Daily archive limit reached.':r?.note || 'Waiting for the next check.';
  return {free:mb(s.free),goal:mb(s.target+s.reserved),held:mb(s.reserved),state,
    note:moving?(state==='Preparing'?r.note:`${gb(moving.bytes)}  ·  ${state}`):reason,route:moving?`${moving.folder??'Downloads'}  →  ${location(moving.folder).to}`:'',
    filename:moving?r.current!:'',proof:moving?`${r.completed} / ${r.count??'–'} verified  ·  ${gb(r.released)} released`:
      s.recoverable && s.gap?`Last estimate: up to ${gb(s.recoverable)}`:r?.completed?`${gb(r.released)} released last run`:'',
    folders,points:week(ledger,now,s.free)};
}

// The replay has no personal labels, paths, file names or measurements.
export function sample() {
  const folders=[
    ['Movies',42000,30000,'Archive older recordings','A 6 GB recording is 42 days old. It is local, closed and unpinned. The archive has enough room.'],
    ['Build caches',28000,18000,'Keep active builds','An open build still uses these files. Room leaves the entire working copy alone.'],
    ['Virtual machines',36000,50000,'Keep virtual disks','Virtual disks belong to the container manager. Never delete them directly.'],
    ['Design library',22000,30000,'Monitor only','No automatic rule is enabled for this folder.'],
    ['Projects',18000,24000,'Keep pinned projects','Pinned projects are excluded from every archive run.'],
    ['Downloads',14000,20000,'Wait for older files','These downloads are less than 30 days old.'],
    ['Audio',9000,12000,'Keep whole projects','Projects are kept together, including their media.'],
    ['App data',6000,10000,'Monitor only','Managed by the app that created it.']
  ].map(([name,used,limit,rule,detail])=>({name,used,limit,rule,detail,known:true,stamp:'Example folder'}));
  const points=Array.from({length:bins},(_,i)=>({known:true,label:i===bins-1?'Now':`${bins-i-1} h ago`,
    value:Math.round(112000-i*111+1300*Math.sin(i/8)+370*Math.cos(i/1.8)+(i>85 && i<137?5500:0)),event:i===86?'Build caches · cleaned 5.50 GB':''}));
  points[bins-1].value=94000;
  return {free:94000,goal:100000,held:0,state:'Example',note:'',route:'',filename:'',proof:'',folders,points};
}

export async function studio(demo:boolean) {
  const binary=join(root,'.room-build','studio');
  if(!existsSync(binary)) throw new Error('Build the native view first: sh studio/build.sh');
  const dir=mkdtempSync(join(tmpdir(),'room-view-'));
  const path=join(dir,'display');
  let timer:NodeJS.Timeout|undefined;
  try {
    let last=0,ledger:Ledger={points:[],actions:[]};
    const refresh=()=>{
      const now=Date.now();
      if(now-last>=30000) { ledger=readLedger(now); last=now; }
      writeFileSync(path+'.tmp',JSON.stringify(live(inspect(true),ledger,now)),{mode:0o600});
      renameSync(path+'.tmp',path);
    };
    writeFileSync(path+'.demo',JSON.stringify(sample()),{mode:0o600});
    if(!demo) refresh();
    const child=spawn(binary,[path,demo?'demo':'live'],{stdio:'inherit'});
    if(!demo) timer=setInterval(()=>{try { refresh(); } catch { rmSync(path,{force:true}); }},2000);
    await new Promise<void>((resolve,reject)=>{
      child.on('error',reject);
      child.on('exit',code=>code===0?resolve():reject(new Error(`Room window closed (${code})`)));
    });
  } finally { clearInterval(timer); rmSync(dir,{recursive:true,force:true}); }
}
