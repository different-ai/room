import { activity, runProgress, type Audit, type State } from "./audit.ts";
import { capacity } from "./quota.ts";
import { location } from "./actions.ts";
import type { Job, Settings } from "./jobs.ts";
import type { RecoverySummary } from "./recovery.ts";

export const ink = "#f0f2ed", muted = "#a1abb5", quiet = "#8090a0", line = "#303b45";
export const paper = "#0d1218", amber = "#ffc166", mint = "#65e1b7", blue = "#91c4ff", red = "#ff9783";
export type Part = [string, string, boolean?, string?];
export type Row = Part[];
export const p = (text: string, color = ink, strong = false, fill?: string): Part => [text,color,strong,fill];
export const cells = (row: Row) => row.reduce((n,[s]) => n+Array.from(s).length,0);
export const spaces = (n: number) => " ".repeat(Math.max(0,n));
export const clean = (s: string) => s.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,"?");
export const clip = (s: string,n: number) => s.length<=n ? s : s.slice(0,Math.max(0,n-1))+"…";
export const fmt = (n?: number | null) => n == null ? "—" : n>0 && n<1e8 ? `${Math.ceil(n/1e6)} MB` : `${(n/1e9).toFixed(2).replace(/\.00$/,"")} GB`;

type Overview = Pick<Audit,"free"|"target"|"reserved"|"gap"|"maximum"|"residual"|"bound"|"mode"|"activity"|"progress"> & {
  budgets: readonly { name:string; used?:number|null; limit?:number|null; background?:string; error?:string;
    response?:{label:string;detail:string;batch?:string} }[];
  route?: Audit["route"];
  checking?: boolean;
  checkingFolders?: boolean;
  conflicts?: number | null;
  cloud?: number | null;
  review?: number;
  reviewConflicts?: number;
  count?: number | null;
  breakdown?: Audit["breakdown"];
  scanFailed?: boolean;
  current?: string;
  transfer?: NonNullable<State["latest"]>["transfer"];
  lastMove?: { at:string; bytes:number };
  offDisk?: { count:number; bytes:number };
  netChange?:number;
  multiple?:boolean;
  queues?:Audit["queues"];
  unavailable?:string[];
  reason?:string;
};

type Scan = Pick<Audit,"at"|"eligible"|"cloud"|"fit"|"route"> & Partial<Pick<Audit,"budgets"|"conflicts"|"transfers"|"count"|"breakdown"|"queues"|"multiple"|"unavailable">>;
export function liveOverview(s: State, audit?: Scan, folders = audit?.budgets): Overview {
  // A newer run supersedes an older inventory, even before the next full scan.
  const run = s.latest;
  const newer = run && run.target===s.target && audit && Date.parse(run.at)>audit.at && s.mode==="target";
  const pending = (run?.outcome === "working" && !audit) || (newer && run.potential!=null)
    ? run.potential ?? null : audit ? audit.eligible : s.recoverable;
  const estimate = audit?.route === null ? {maximum:0,residual:s.gap,bound:"No archive rule"} :
    capacity(s.gap,pending,audit?.cloud ?? null,audit?.fit?.skipped ? audit.fit.recoverable : undefined);
  return { ...s, ...estimate, activity:activity(s,pending), progress:runProgress(s), route:audit?.route,
    current:run?.current, transfer:run?.transfer,
    multiple:run?.multiple || audit?.multiple,queues:audit?.queues,unavailable:audit?.unavailable,reason:run?.note,
    count:newer && run.count!=null ? Math.max(0,run.count-run.completed) : audit?.count,
    breakdown:audit?.breakdown,
    reviewConflicts:audit?.transfers?.reviewItems.filter(e=>e.conflict).length,
    netChange:run?.outcome === "working" ? s.free-run.before : undefined,
    offDisk:audit?.transfers && {count:audit.transfers.offDisk,bytes:audit.transfers.bytes},
    lastMove:audit?.transfers?.recent.find(e=>e.event==="released"),
    cloud:audit?.cloud, conflicts:newer ? run.conflicts : audit?.conflicts, review:audit?.transfers?.review,
    budgets:folders ?? s.budgets, checking:!audit, checkingFolders:!folders };
}

export function moving(a: Overview) {
  return a.activity === "Archiving" && a.progress?.inFlight === true;
}

export function promptAction(width:number, notice?:string): Row {
  if (notice) return [p(clip(notice,width),notice.startsWith("Copied") ? mint : amber,true)];
  return [p("[c] ",blue,true),p(width>=54 ? "Copy prompt to find more space and draft new rules" :
    "Copy prompt to find more space",blue)];
}

// The wave shows motion only. Only a disk reading can change the free-space count.
export const waveFrames = 30;
function track(frame: number | undefined, length:number): Row {
  if (length<3) return [p(" → ",muted)];
  if (frame === undefined) return [p("  "),p("─".repeat(length),line),p("→  ",muted)];
  const head = Math.floor((frame % waveFrames)*(length+6)/waveFrames);
  const wave = [p("◆",ink,true),p("━",mint),p("━","#54c8ab"),p("━","#409782"),
    p("─","#357769"),p("─","#2e5c56"),p("─","#264641")];
  const parts: Row = [p("  ")];
  for (let i=0; i<length; i++) {
    const trail = head-i;
    parts.push(wave[trail] ?? (trail === -1 ? p("›",amber,true) : p("─",line)));
  }
  return [...parts,p("→  ",head>=length-1 ? mint : quiet,true)];
}

export function transferStage(id:string | undefined, events:Audit["transfers"]["recent"]) {
  if (!id) return "Moving";
  switch (events.find(e=>e.id===id)?.event) {
    case "started": return "Uploading";
    case "verified": return "Verified";
    case "moved": return "Freeing space";
    case "stored": return "Checking original";
    case "released": return "Released";
    default: return "Preparing";
  }
}

function archiveStatus(a: Overview) {
  if (moving(a)) return "Active";
  if (a.activity === "Archiving") return "Rechecking space";
  if (["Stopped","Paused","Monitor","Daily limit","Target met"].includes(a.activity)) return a.activity;
  if (a.scanFailed) return "Scan failed · r to retry";
  if (a.checking) return a.multiple ? "Checking routes…" : "Checking Downloads…";
  if (a.bound === "Inventory unknown") return a.multiple?"Inventory unavailable":"Downloads unavailable";
  if (a.bound === "Quota unknown") return "iCloud quota unknown";
  if (!a.maximum && a.bound === "iCloud capacity") return "Not enough iCloud space";
  if (a.activity === "Blocked") return "Needs attention · room status";
  if (a.gap && a.maximum === 0) return "Idle · No eligible videos";
  if (a.activity === "Waiting" && a.count) return `${a.count} queued · next check`;

  return a.activity;
}

function queueRows(a:Overview,width:number):Row[] {
  const rows:Row[]=[];
  const add=(text:string,color=muted)=>rows.push([p(clip(text,width),color)]);
  const b=a.breakdown;
  if (b && !a.progress && a.count===0) {
    const total=b.recent+b.offline+b.protectedCount+(b.uncredited ?? 0)+(a.conflicts ?? 0);
    const reasons=[`${total} checked`,b.recent && `${b.recent} too recent`,b.offline && `${b.offline} not local`,
      b.protectedCount && `${b.protectedCount} protected or excluded`].filter(Boolean).join(" · ");
    if (reasons.length<=width) add(reasons);
    else for (const reason of reasons.split(" · ")) add(reason);
    if (b.uncredited) add(`${b.uncredited} without confirmed private storage`,amber);
    if (b.nextAgeAt && b.nextAgeAt>Date.now()) {
      const date=new Date(b.nextAgeAt).toLocaleDateString(undefined,{month:"short",day:"numeric"});
      add(`Next video reaches the age limit ${date}`);
    }
  }
  const linked = Math.min(a.conflicts ?? 0,a.reviewConflicts ?? 0);
  if (a.conflicts) {
    const issue=`${a.conflicts} name conflict${a.conflicts===1 ? "" : "s"} skipped`;
    add(linked ? `${issue} · review in 3 Activity` : issue,amber);
  }
  const other=(a.review ?? 0)-linked;
  if (other>0) add(`${other} transfer${other===1 ? "" : "s"} to review · 3 Activity`,amber);
  return rows;
}

function goalRows(a: Overview, width:number, frame?:number): Row[] {
  const goal = a.target + a.reserved;
  const percent = (n:number) => n >= goal ? 100 : Math.min(99,Math.floor(100*n/goal));
  const free = percent(a.free);
  const possible = a.route === null ? 0 : a.maximum;
  const end = percent(a.free + (possible ?? 0));
  const wide = width>=70;
  const spacer = wide ? " " : "";
  const gutter = width>=80 ? 4 : 2;
  const room = width-(wide ? 43 : 24)-gutter;
  const steel = "#536475", border = "#3d4f5f";
  const heading = `${free}% of target`;
  const gap = a.gap ? `${fmt(a.gap)} to go` : "Goal met";
  const legend:Row[] = [
    [p(`□  ${fmt(a.free)} free`,mint,true)],
    [p(`   ${fmt(a.target)} target`,ink)],
    [p(`   ${gap}`,a.gap ? ink : mint,true)],
    a.reserved ? [p(`+ ${fmt(a.reserved)} reserved`,muted)] : [],
  ];
  if (possible) {
    legend.push([p(`↑  ${fmt(possible)} ${room>=30 ? "could be freed" : "possible"}`,amber,true)],
      [p(`   Up to ${fmt(a.free+possible)} free`,muted)],
      [p(a.residual ? `   ${fmt(a.residual)} ${room>=26 ? "still needed" : "left"}` : "   Goal within reach",muted)]);
  } else if (a.offDisk?.count) {
    legend.push([p(`${fmt(a.offDisk.bytes)} archived`,blue,true)],
      [p(`${a.offDisk.count} ${a.multiple?"files":a.offDisk.count===1 ? "video" : "videos"} off disk`,muted)]);
  }
  const size = wide ? 43 : 24;
  const grid:Row[] = [[p("╭─ ",border),p(heading,quiet),p(" "+"─".repeat(size-heading.length-5)+"╮",border)]];
  const glow = ["#c68d42","#f7b453","#ffe3a3","#fff7d5","#ffe3a3","#f7b453","#c68d42"];
  for (let start=0;start<100;start+=20) {
    const inRow = (n:number) => Math.min(20,Math.max(0,n-start));
    const row:Row = [p("│ ",border),p(("□"+spacer).repeat(inRow(free)),mint)];
    for (let i=inRow(free);i<inRow(end);i++) {
      const delay = Math.round((waveFrames-glow.length)*(start+i-free)/Math.max(1,end-free-1));
      const color = frame===undefined ? amber : glow[frame-delay] ?? "#bc853e";
      row.push(p("↑"+spacer,color,true));
    }
    row.push(p(("■"+spacer).repeat(20-inRow(end)),steel),p(wide ? "│" : " │",border));
    grid.push(row);
  }
  grid.push([p("╰"+"─".repeat(size-2)+"╯",border)]);
  return grid.map((row,i)=>[...row,p(spaces(gutter)),...(legend[i] ?? []).map(([text,color,strong])=>p(clip(text,room),color,strong))]);
}

type ViewOptions = {
  stage?:string; frame?:number; height?:number; interactive?:boolean; notice?:string; recovery?:boolean;
  last?:{name:string; bytes:number; at:string};
  manager?:{summary?:RecoverySummary;rules:Partial<Record<Job,Settings>>;results:Record<string,{error?:string;items?:number;at:number}|null>};
};

export function transferRows(a:Overview,width:number,options:ViewOptions):Row[] {
  if (a.route===null && !moving(a)) return [[p("No archive rule configured",muted)]];
  const rows:Row[]=[];
  const active=moving(a);
  const status=archiveStatus(a);
  const warning=!a.checking && (a.activity==="Blocked" || a.scanFailed || a.maximum===null || a.bound==="iCloud capacity");
  const empty=status==="Idle · No eligible videos";
  const state=active ? "● Active" : empty ? "○ Idle" : `○ ${status}`;
  const color=active ? mint : warning ? amber : muted;
  const current=active ? location(a.transfer?.folder) : a.route;
  const from=!active && a.multiple ? "Enabled folders" : active && (a.transfer?.folder==="Cap" || a.transfer?.folder==="Ableton") ? a.transfer.folder :
    clean(current?.from ?? "~/Downloads").replace(/^~\//,"");
  const to=!active && a.multiple ? "iCloud Drive/Room" : clean(current?.to ?? "iCloud Drive/Room/Downloads");
  const age=a.route?.age.replace(/^(\d+)d$/,"$1 days").replace(/^(\d+)h$/,"$1 hours");
  const nothing=a.multiple?"No eligible files":"No eligible videos";
  const right=empty ? nothing : age && !active && !a.multiple ? `Videos older than ${age}` : "";
  const statusRow=[p(state,color,true),p("   ")];
  const split=cells(statusRow)+from.length+to.length+8>width;
  const left=split ? [] : statusRow;
  const space=width-cells(left)-from.length-to.length-5;
  const showRight=!split && !!right && space>=right.length+(empty ? 4 : 8);
  const length=Math.min(20,space-(showRight ? right.length+3 : 0));
  const route=[...left,p(from),...track(active ? options.frame : undefined,length),p(to)];
  if (split) rows.push([p(state,color,true),...(empty ? [p(` · ${nothing}`,muted)] : [])]);
  if (showRight) route.push(p(spaces(width-cells(route)-right.length)),p(right,empty ? muted : quiet));
  rows.push(route);
  if (empty && !split && !showRight) rows.push([p(nothing,muted)]);

  const fileRow=(label:string,name:string,detail:string,highlight:boolean)=>{
    const room=width-label.length-detail.length-4;
    const safe=clean(name);
    const display=safe.length<=room ? safe : room>8 ? `${safe.slice(0,room-5)}…${safe.slice(-4)}` : clip(safe,room);
    rows.push([p(`${label}  `,highlight ? amber : quiet,true),p(display,highlight ? ink : muted),
      p(spaces(width-label.length-2-display.length-detail.length)),p(detail,muted)]);
  };
  if (active && options.interactive && a.current) {
    fileRow(options.stage ?? "Moving",a.current,a.transfer ? fmt(a.transfer.bytes) : "",true);
  } else if (!a.progress && options.interactive) {
    const last=options.last ?? a.lastMove;
    if (last) {
      const when=new Date(last.at).toLocaleString(undefined,{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});
      fileRow("Last moved",options.last?.name ?? "",`${fmt(last.bytes)} · ${when}`,false);
    }
  }
  if (a.progress) {
    const {completed,total,transferred}=a.progress;
    const count=`${completed} of ${total} ${a.multiple?"files":"videos"} moved`;
    const amount=`${fmt(transferred)} verified`;
    const row=[p(count),p(`  ·  ${amount}`,muted)];
    if (cells(row)>width) rows.push([p(count)],[p(amount,muted)]);
    else rows.push(row);
    if (a.netChange!=null && completed) {
      const change=`Free space this run  ${a.netChange<0 ? "−" : "+"}${fmt(Math.abs(a.netChange))}`;
      const delta=p(change,a.netChange>0 ? mint : muted);
      if (cells(row)+change.length+2<=width) row.push(p(spaces(width-cells(row)-change.length)),delta);
      else rows.push([delta]);
    }
  }
  return rows;
}

export function overviewPanels(a: Overview, width: number, options: ViewOptions = {}) {
  const rows: Row[] = [];
  const add = (...parts: Row) => rows.push(parts);
  const pair = (left: Row, right: Row) => {
    if (cells(left)+cells(right)+2 > width) { add(...left); add(...right); }
    else add(...left,p(spaces(width-cells(left)-cells(right))),...right);
  };
  const height=options.height ?? 0;
  const divider=()=>add(p("─".repeat(width),line));
  const title = (text:string) => p(text,ink,true);
  const dock=transferRows(a,width,options);
  if (options.interactive) dock.unshift([p("─".repeat(width),line)]);
  // Reserve the route and the full grid before giving space to folder bars.
  const bodyHeight=height-dock.length-4-Number(height>=22)-Number(height>=32);
  const idle=options.interactive && !a.checking && !a.scanFailed && a.activity==="Idle" && a.count===0;
  if(options.manager && options.interactive) {
    const {summary,rules,results}=options.manager;
    const lineItem=(name:string,value:string,color=muted)=>{
      const right=clip(clean(value),Math.max(12,width-19));
      pair([p(clip(clean(name),width-right.length-2))],[p(right,color)]);
    };
    const heading=(text:string,right="")=>pair([title(text)],[p(right,quiet)]);
    const over=(b:Overview["budgets"][number])=>Math.max(0,(b.used??0)-(b.limit??Infinity));
    const sorted=[...a.budgets].sort((a,b)=>over(b)-over(a));
    const stale=(b:Overview["budgets"][number])=>!!b.error || b.background==="scan timed out" && !("measuredAt" in b &&
      typeof b.measuredAt==="number" && Date.now()-b.measuredAt<300000);
    const active=moving(a);
    rows.push(...goalRows(a,width,active ? options.frame : undefined));
    if(bodyHeight>=21) add();
    const status=active?"● Archiving":idle?"Nothing moving":archiveStatus(a);
    const hint=active?`${a.progress!.total-a.progress!.completed} left in this batch`:
      idle?"No eligible files":a.activity==="Waiting"?"Next check within 5 min":"";
    pair([p(status,active?mint:ink,true)],[p(hint,muted)]);
    if (a.activity==="Blocked" && a.reason) add(p(clip(clean(a.reason.split("UserInfo=")[0]),width),amber));
    if (active && a.residual && a.multiple) add(p("Grid estimate covers this batch only",quiet));
    if (idle) add(p("Automatic checks every 5 min",muted));
    rows.push(...queueRows(a,width));
    if (Object.keys(rules).length) add(p("[a] Manage automatic rules",blue,true));
    if (options.notice) add(p(clip(options.notice,width),blue));
    divider();
    const grouped=Object.entries(a.queues??{}).filter(([,q])=>q.count);
    if(grouped.length) {
      heading("Archive queue","Last scan · potential");
      for(const [folder,q] of grouped) lineItem(folder==="ZIPs"?"Downloads ZIPs":folder,
        `${q.count} files   ${fmt(q.potential)}   → iCloud`,blue);
    } else if(active) lineItem("In progress",`${a.transfer?.folder??"Downloads"} → iCloud`,mint);
    const review=summary?.batches.filter(b=>{
      const mode=b.id==="models" ? rules.whisper?.mode==="automatic" && rules.diffusion?.mode==="automatic" :
        rules[b.id as Job]?.mode==="automatic";
      return b.count && !mode && !a.queues?.[b.id==="desktop"?"Desktop":b.id] &&
        !a.budgets.some(x=>x.response?.batch===b.id && x.response.label==="Emulator uses it") &&
        !(b.id==="desktop" && a.budgets.some(x=>x.response?.label==="Auto archive"));
    })??[];
    if(review.length) {
      heading("Ready for review","5 Review");
      for(const b of review) lineItem(b.name,`${b.count} items   ${fmt(b.potential)} potential`,amber);
    }
    const blocked=(a.unavailable??[]).filter(name=>!active || name!==a.transfer?.folder)
      .map(name=>[name,results[name.toLowerCase()]?.error??"Check access"]);
    for (const id of ["browser","temp","whisper","diffusion"] as const)
      if(rules[id]?.mode==="automatic" && results[id]?.error) blocked.push([id,results[id]!.error!]);
    if(blocked.length){
      heading("Blocked rules","2 Rules");
      for (const [name,why] of blocked) lineItem(name,why,amber);
    }
    const automatic=(b:Overview["budgets"][number])=>b.response?.label==="Auto archive" ||
      (b.response?.batch==="models" && rules.whisper?.mode==="automatic" && rules.diffusion?.mode==="automatic") ||
      (b.response?.batch && rules[b.response.batch as Job]?.mode==="automatic");
    for(const managed of [true,false]){
      const group=sorted.filter(b=>over(b)>0 && !!automatic(b)===managed);
      if(!group.length) continue;
      heading(managed?"Automatic · over budget":"App or manual review","2 Rules");
      for(const b of group){
        const detail=stale(b)?"Last reading":b.response?.label??"Review";
        const n=over(b);
        lineItem(b.name,`${detail} · ${fmt(n)} over`,stale(b)?quiet:n>=10e9 || n>=b.limit! ? red : amber);
      }
    }
    if (a.offDisk?.count && a.maximum) lineItem("Verified off disk",`${a.offDisk.count} files · ${fmt(a.offDisk.bytes)}`,mint);
    if (a.gap && !active && proposalNeeded(a)) add(...promptAction(width));
    if(bodyHeight>=20) add();
    divider();
    heading("Folder budgets","Usage / limit");
    for (const b of sorted) {
      const ratio=b.used==null || !b.limit?0:b.used/b.limit;
      const color=stale(b)?quiet:ratio>=1.5?red:ratio>1?amber:mint;
      const text=b.used==null ? "Unavailable" : `${stale(b)?"Last: ":""}${fmt(b.used)} / ${fmt(b.limit)}  ${Math.round(100*ratio)}%`;
      const n=Math.max(0,width-28-text.length);
      const filled=Math.min(n,Math.round(n*ratio));
      pair([p(clip(clean(b.name),Math.min(24,width-text.length-2)).padEnd(n?26:0)),
        p("━".repeat(filled),color),p("─".repeat(n-filled),line)],[p(text,color)]);
    }
    return {rows,dock};
  }
  if (idle) {
    pair([p("0 files moving",ink,true),p(" · Queue empty",muted)],
      [p(options.recovery ? "[5] Recovery plan · not queued" : "No eligible videos",blue)]);
    if (bodyHeight>=20) add();
  }
  const top=options.interactive && bodyHeight>=(idle ? 15 : 14) ? Math.min(3,a.budgets.length) : 0;
  function budgets(start:number,end:number) {
    const subset=a.budgets.slice(start,end);
    const more=end<a.budgets.length;
    const note=more ? `${end} of ${a.budgets.length} · ↓ More` : a.checkingFolders ? "Updating usage…" : "When over budget · 2 Rules";
    pair([title(start ? "More folder budgets" : "Folder budgets")],[p(note,quiet)]);
    if (bodyHeight>=20 && !start) add();
    const label = Math.min(width>=72 ? 25 : 16,Math.max(10,...subset.map(b => b.name.length+2)));
    const column=width>=74 ? Math.min(20,Math.max(7,...subset.map(b=>(b.response?.label.length ?? 5)+2))) : 0;
    for (const b of subset) {
      const stale=(b.background ?? b.error)==="scan timed out";
      const name = clip(clean(b.name),label-1).padEnd(label);
      const action=clean(b.response?.label ?? "Alert");
      const badge=column ? [p(clip(action,column-2).padEnd(column),action==="Auto archive" ? mint : action==="Alert" ? quiet : blue)] : [];
      if (b.used == null || !b.limit) {
        pair([p(name),...badge],[p(stale ? "Timed out" : a.checkingFolders ? "Checking…" : "Unavailable",quiet)]);
        if (!column && b.response) add(p(`  ${action}`,blue));
        continue;
      }
      const ratio = b.used/b.limit;
      const percent = `${Math.round(100*ratio)}%`;
      const size = `${stale ? "Last: " : ""}${fmt(b.used)} / ${fmt(b.limit)}`;
      const color = ratio>1 ? red : ratio>=.8 ? amber : blue;
      const length = Math.max(0,width-label-column-31-(stale ? 6 : 0));
      const filled = Math.min(length,Math.round(length*ratio));
      const bar = length>=8 ? [p("━".repeat(filled),color),p("─".repeat(length-filled),line)] : [];
      pair([p(name),...badge,...bar],[p(size,muted),p(percent.padStart(7),color,true)]);
      if (!column && b.response) add(p(`  ${action}`,blue));
    }
    if (!subset.length) add(p(a.checkingFolders ? "Checking folders…" : "No budgets configured",quiet));
  }
  if (top) {
    budgets(0,top);
    if (bodyHeight>=18) add();
    divider();
    if (bodyHeight>=17) add();
  }
  rows.push(...goalRows(a,width,moving(a) ? options.frame : undefined));
  if (bodyHeight>=17) add();
  if (a.route !== null) {
    if (a.route) {
      const age = a.route.age.replace(/^(\d+)d$/,"$1 days").replace(/^(\d+)h$/,"$1 hours");
      const rule = `Unpinned videos older than ${age}`;
      const quota = a.cloud == null ? "iCloud quota unknown" : `${fmt(a.cloud)} free in iCloud`;
      pair([p(rule,muted)],[p(quota,muted)]);
    }
    rows.push(...queueRows(a,width));
    if (a.mode==="target" && a.activity==="Idle" && !a.checking && !a.scanFailed)
      add(p("Auto-archive on · checks every 5 minutes",blue));
    if (a.gap && a.mode === "daily" && a.maximum) add(p("Daily limit applies",amber));
  }
  if (options.notice || (!a.checking && proposalNeeded(a))) {
    if (options.interactive && options.recovery && !idle) add(p("[5] Review recovery batches · manual only",blue,true));
    if (options.interactive) add(...promptAction(width,options.notice));
    else add(p("Find more space: room prompt --copy",blue));
  }
  if (!options.interactive) rows.push(...dock);
  if (!top || top<a.budgets.length) {
    if (options.interactive) divider(); else add();
    budgets(top,a.budgets.length);
  }
  return {rows,dock:options.interactive ? dock : []};
}

export function overview(a:Overview,width:number,options:ViewOptions={}) {
  const {rows,dock}=overviewPanels(a,width,options);
  return [...rows,...dock];
}

export function proposalNeeded(a: Overview) {
  return a.gap>0 && (a.route===null || (a.residual??0)>0);
}

export function ruleRows(a: Overview, audit: Audit | undefined, width:number, notice?:string) {
  const rows:Row[]=[];
  const pair = (name:string,value:string,color:string) =>
    rows.push([p(clip(clean(name),width-value.length-1),ink,true),p(spaces(width-name.length-value.length)),p(value,color)]);
  const note = (text:string,color=muted) => rows.push([p(clip(clean(text),width),color)]);
  pair(`Keep ${fmt(a.target)} free`,a.gap ? `${fmt(a.gap)} short now` : "Met",a.gap ? amber : mint);
  if (a.reserved) note(`${fmt(a.reserved)} reserved for jobs`);
  if (a.residual) note(`After current rules: at least ${fmt(a.residual)} short`);
  if (notice || proposalNeeded(a)) rows.push(promptAction(width,notice));
  rows.push([]);
  if (!audit) { note("Checking rules…"); return rows; }
  const {route,transfers} = audit;
  if (route) {
    pair(a.multiple?"Archive routes":"Archive old videos",archiveStatus(a),a.activity==="Archiving" ? mint : amber);
    note(`${route.from} → ${route.to}`);
    note(`${route.files.join("  ")}  ·  older than ${route.age}  ·  skip pinned`,blue);
    note(`${audit.count ?? "?"} eligible · ${fmt(audit.eligible)} · ${fmt(audit.cloud)} left in iCloud`);
    if (audit.fit?.skipped) note(`${audit.fit.skipped} files exceed remaining quota`,amber);
    rows.push(...queueRows(a,width));
    if (transfers.local) note(`${transfers.local} archived files are back on this Mac`);
  } else note("No live archive rule",amber);
  if (audit.budgets.length) rows.push([], [p("─".repeat(width),line)], []);
  for (const b of audit.budgets) {
    pair(b.name,`${b.response?.label ?? "Alert"} · ${b.status}`,b.status==="Within budget" ? blue : amber);
    note(`${fmt(b.used)} / ${fmt(b.limit)}  ${b.source}`);
    if (b.response) {
      for (let text=b.response.detail;text;) {
        const split=text.length<=width ? text.length : text.lastIndexOf(" ",width);
        const end=split>0 ? split : width;
        note(text.slice(0,end),blue);
        text=text.slice(end).trimStart();
      }
      if (b.response.batch) note(b.response.batch==="temp"?"room maintenance":`room recovery --list ${b.response.batch}`,quiet);
      if (b.response.label==="Review archive") note(`Preview files: room actions --list ${JSON.stringify(b.name)}`,quiet);
    }
    if (b.growth) {
      const {delta,from,to,increases,intervals}=b.growth;
      const minutes=Math.max(1,Math.round((to-from)/60000));
      const span=minutes<60 ? `${minutes}m` : `${(minutes/60).toFixed(1)}h`;
      note(`${delta<0 ? "−" : "+"}${fmt(Math.abs(delta))} over ${span} · grew in ${increases}/${intervals} intervals`,delta>0 ? amber : muted);
    }
    if (b.background==="access denied") {
      note(b.used===null ? "macOS blocked access to this folder." :
        "Measured here. macOS blocked the background scan.",b.used===null ? amber : quiet);
    } else if (b.background==="scan unavailable") note("Background scan unavailable.",amber);
    else if (b.background==="scan timed out") note("Scan timed out · r to measure again",amber);
    rows.push([]);
  }
  return rows;
}

export function printOverview(a: Audit) {
  return overview({...a,review:a.transfers.review,reviewConflicts:a.transfers.reviewItems.filter(e=>e.conflict).length},72).map(row=>row.map(([text])=>text).join("").trimEnd()).join("\n");
}
