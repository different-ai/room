import { createCliRenderer, TextRenderable } from "@opentui/core";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { join } from "node:path";
import { readFileSync, watch, type FSWatcher } from "node:fs";
import { recent, savedScreen, type Audit, type State } from "./audit.ts";
import { history, type Event } from "./engine.ts";
import { copyPrompt } from "./prompt.ts";
import { inspect } from "./service.ts";
import { hash, state } from "./storage.ts";
import { jobs, results, rules, toggle, type Job } from "./jobs.ts";
import policy, { configName, configPath } from "./config.ts";
import type { Review } from "./examples/next.run.ts";
import { hasRecovery, type RecoverySummary } from "./recovery.ts";
import { reviewKey, savedReview, saveReview } from "./review-cache.ts";
import { amber, blue, cells, clean, clip, fmt, ink, line, liveOverview, mint, moving, muted,
  overviewPanels, p, paper, promptAction, proposalNeeded, quiet, red, ruleRows, spaces, transferRows, transferStage, waveFrames, type Row } from "./overview.ts";
import { layout, contentWidth, tabs } from "./layout.ts";
import { readLedger, recordSpace, type Ledger } from "./space-log.ts";
import { period, ranges, timelineRows, type Range } from "./timeline.ts";

const node = process.argv[2] || "node";
const scanner = fileURLToPath(new URL("./audit.ts", import.meta.url));
const ui = await createCliRenderer({ backgroundColor: paper, screenMode: "alternate-screen", useMouse: false,
  consoleMode: "disabled", exitOnCtrlC: true, maxFps: 240 });
const panel = new TextRenderable(ui, { width:"100%", height:"100%", wrapMode:"none", selectable:false });
ui.root.add(panel);
const time = (s: number|string) => new Date(s).toTimeString().slice(0,8);
const reduceMotion = process.env.ROOM_REDUCE_MOTION === "1";
let pulse: ReturnType<typeof setInterval> | undefined, frame = 0;
const priorFolders=savedScreen("folders");
let live: State | undefined, archive=savedScreen("archive",900_000)?.data, folders=priorFolders?.data;
const previousReview=savedReview(hasRecovery);
let proposal: Review | undefined=previousReview?.kind==="sample" ? previousReview.data : undefined;
let recovery: RecoverySummary | undefined=previousReview?.kind==="recovery" ? previousReview.data : undefined;
const reviewAge=300_000;
let reviewTimer:ReturnType<typeof setTimeout>|undefined;
const dateFormat=new Intl.DateTimeFormat(undefined,{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});
const stamp=(at:number)=>dateFormat.format(at);
let journal: ReturnType<typeof recent> | undefined;
let last: Event | undefined;
let range:Range="h", ledger:Ledger|undefined, chart:Row[]|undefined;
let chartKey="", loggedAt=0;
let focus:number|undefined;
let reader:Worker|undefined, reading=false, queued=false;
function acceptLedger(value:Ledger) {
  reading=false;
  ledger=value;
  chart=undefined;
  if(!done && tab===5) draw();
  if(queued) loadTimeline();
}
function loadTimeline() {
  if(done) return;
  if(reading) {queued=true;return;}
  queued=false;
  reading=true;
  try {
    if(!reader) {
      reader=new Worker(new URL("./timeline-worker.ts",import.meta.url).href);
      reader.onmessage=e=>acceptLedger(e.data);
      reader.onerror=()=>{reader?.terminate();reader=undefined;acceptLedger(readLedger());};
    }
    reader.postMessage("refresh");
  } catch { acceptLedger(readLedger()); }
}
function refreshJournal() {
  const events=history();
  journal=recent(events);
  last=events.find(e=>e.event==="released");
}
let reviewing = false, reviewError = "";
let policies=rules(), outcomes=results(), receipts=results("cleanup");
let editing=false, selected=0, confirm=false;
const ids=()=>Object.keys(policies) as Job[];
let tab = 0, scroll = 0, limit = 0, done = false;
const loading = new Set<string>();
const errors = { status:"", archive:"", folders:"" };
function currentView(state: State) {
  const view = liveOverview(state,archive,folders);
  return { ...view, scanFailed:!!errors.archive, checking:view.checking && !errors.archive,
    checkingFolders:view.checkingFolders && !errors.folders };
}
let notice = "", dismiss: ReturnType<typeof setTimeout> | undefined;
let config = "";
const children = new Set<ReturnType<typeof execFile>>();

function draw() {
  if (done) return;
  const width = ui.width, height = ui.height;
  const home = live ? currentView(live) : undefined;
  const audit = archive && { ...archive, budgets:folders ?? [] };
  const animate = home && moving(home) && !errors.status && !reduceMotion && width>=52 && height>=13;
  if (animate && !pulse) {
    pulse=setInterval(()=>{frame=(frame+1)%waveFrames;draw();},80);
  } else if (!animate && pulse) {
    clearInterval(pulse); pulse=undefined; frame=0;
  }
  if (width < 52 || height < 13) {
    panel.content = ` Room  /  ${live ? fmt(live.free)+" free" : "Connecting"}\n Enlarge to 52 × 14.  q Quit`;
    return;
  }
  const w = contentWidth(width), small = w < 72;
  const rows: Row[] = [];
  let dock:Row[]=[];
  const pair = (left: Row, right: Row): Row => [...left,p(spaces(w-cells(left)-cells(right))),...right];
  const rule = [p("─".repeat(w),line)];
  const row = (...s: Row) => rows.push(s);
  const split = (left: Row,right: Row) => rows.push(pair(left,right));
  const title = (text: string,more = "") => split([p(text,ink,true)], [p(more,quiet)]);
  const blank = () => row();
  const logs = audit?.transfers;
  const stage=home?.transfer ? transferStage(home.transfer.id,journal ?? []) : undefined;
  const options={interactive:true,height,stage,frame:animate ? frame : undefined,notice,recovery:hasRecovery,last};
  if ((tab!==0 || editing) && home) dock=[rule,...transferRows(home,w,options)];
  if(editing) {
    title("Automatic rules","Esc · Back");
    row(p("Runs below the free-space goal in target mode.",muted));
    const key=ids()[selected], setting=policies[key]!;
    const meaning=jobs[key][2]+` · older than ${setting.hours}h`+(setting.batch?` · up to ${setting.batch} per check`:"");
    for(let i=0;i<meaning.length;i+=w) row(p(meaning.slice(i,i+w),blue));
    if(setting.repo) row(p(clip(clean(setting.repo),w),quiet));
    if(jobs[key][2].startsWith("Archive")) row(p("Verify upload first · restore by move ID",muted));
    else row(p("Deletion is permanent. No restore in Room.",amber,true));
    row(p("↑↓ Choose   Enter Change",blue,true));
    rows.push([p("─".repeat(w),line)]);
    for(const [index,id] of ids().entries()) {
      const on=policies[id]!.mode==="automatic", focus=index===selected;
      split([p((focus?"› ":"  ")+jobs[id][0],focus?amber:ink,focus)],[p(on?"Automatic":"Review",on?mint:quiet)]);
    }
    if (confirm) {
      rows.length=0;
      title(jobs[key][0],"Esc · Cancel");
      row(p(`Press y to ${setting.mode==="automatic"?"disable":"enable"} this rule`,amber,true));
      if (!jobs[key][2].startsWith("Archive")) row(p("Deletion is permanent.",amber));
      for(let i=0;i<meaning.length;i+=w) row(p(meaning.slice(i,i+w),blue));
      if(setting.repo) row(p(clip(clean(setting.repo),w),quiet));
      scroll=0;
    } else scroll=Math.max(0,rows.length-ids().length+selected-(height-dock.length-7));
  } else if (tab===0 && home) {
    const panels=overviewPanels(home,w,{...options,manager:{summary:recovery,rules:policies,results:outcomes}});
    rows.push(...panels.rows);
    dock=panels.dock;
  } else if (tab === 1 && home) {
    rows.push(...ruleRows(home,audit,w,notice));
  } else if (tab === 2) {
    const cleanups=ids().filter(id=>receipts[id]?.items);
    if(cleanups.length) {
      title("Last cleanup by rule","Items · private bytes");
      for(const id of cleanups) {
        const r=receipts[id];
        split([p(jobs[id][0]),p(small?"":`   ${stamp(r.at)}`,quiet)],[p(`${r.items} · ${fmt(r.private)}`,mint)]);
      }
      blank();
    }
    title("Archive history",logs ? `${logs.offDisk} off disk at audit` : "Loading…");
    const entries = journal ?? logs?.recent;
    if (entries) {
      if (logs) row(p(clip(`${fmt(logs.bytes)} off disk · ${logs.local} local · ${logs.review} to review`,w),muted));
      if (logs?.reviewItems.length) {
        blank();
        title("Needs review");
        for (const item of logs.reviewItems) {
          const size=item.bytes<1e6 ? `${Math.ceil(item.bytes/1000)} KB` : fmt(item.bytes);
          row(p(clean(item.id).slice(0,13).padEnd(16),blue),p(size.padEnd(11)),p(item.conflict ? "Name conflict" : "Check history",amber));
          if (item.conflict) {
            row(p("Same name in source and iCloud.",muted));
            row(p("Both copies kept. Review before replacing.",muted));
          }
        }
      }
      blank();
      row(p("TIME       MOVE ID          SIZE        STATE",quiet));
      for (const e of entries) {
        const tag = e.event === "released" ? "off disk" : e.event;
        row(p(time(e.at).padEnd(11),muted),p(clean(e.id).slice(0,13).padEnd(17),blue),
          p(fmt(e.bytes).padEnd(12)),p(clean(tag),tag === "off disk" ? mint : amber));
      }
      if (!entries.length) row(p("No moves recorded yet.",muted));
    }
  } else if (tab === 3) {
    title(configName,"Read only"); blank();
    for (const [i,s] of config.split("\n").entries()) {
      const chunks: Row = [p(`${String(i+1).padStart(2)}  `,quiet)];
      for (const token of clean(s).split(/("[^"]*"|yield\*|\b(?:export|default|import|const|from|function|Room|Local|Apple|keepFree)\b)/))
        chunks.push(p(token,token.startsWith('"') ? amber : /^(Room|Local|Apple|keepFree)$/.test(token) ? mint : /^(yield\*|export|default|import|const|from|function)$/.test(token) ? blue : ink));
      let current: Row = [], left=w;
      for (const [text,color] of chunks) {
        let rest=text;
        while (rest.length) {
          if (!left) { rows.push(current); current=[p("    ")]; left=w-4; }
          current.push(p(rest.slice(0,left),color));
          const taken=Math.min(rest.length,left);
          rest=rest.slice(taken); left-=taken;
        }
      }
      rows.push(current);
    }
  } else if (tab===5 && live) {
    if(!ledger) row(p("Reading local storage history…",muted));
    else {
      const key=[w,height,range,focus,live.free,live.target,live.reserved,Math.floor(Date.now()/10000)].join(":");
      if (!chart || chartKey!==key) {
        chart=timelineRows(ledger,{at:Date.now(),free:live.free},live.target+live.reserved,range,w,height,focus);
        chartKey=key;
      }
      rows.push(...chart);
    }
  } else if (tab === 4 && hasRecovery) {
    title("Recovery estimates",ids().length?"[a] Manage rules":"Review only");
    if (home) split([p(`${fmt(home.free)} free now`,mint,true)],[p(`${fmt(home.target+home.reserved)} goal`,quiet)]);
    if (reviewError) row(p(reviewError,red));
    if (recovery) {
      const a=recovery;
      row(p(`Last scan · ${stamp(a.at)}`,muted),p(reviewing ? " · Refreshing…" : "",blue));
      split([p(`At scan: ${fmt(a.available)} free`,muted)],[p(`${fmt(a.projected)} projected`,blue,true)]);
      const gap=(home ? home.target+home.reserved : a.target)-a.projected;
      split([p(`${fmt(a.upload)} to upload`,muted)],[p(`${fmt(Math.abs(gap))} ${gap>0 ? "short" : "above goal"}`,gap>0 ? amber : mint)]);
      rows.push(rule);
      title("Batch", "Items    Potential");
      for (const b of a.batches) {
        const label=small ? b.id : `${b.id.padEnd(11)}${b.name}`;
        const value=b.unavailable ? "Unavailable" : `${b.count.toString().padStart(4)}  ${fmt(b.potential).padStart(11)}`;
        split([p(clip(clean(label),w-value.length-1))],[p(value,b.unavailable ? amber : blue)]);
      }
      rows.push(rule);
      if (a.batches.length) row(p(`List files: room recovery --list ${clean(a.batches[0].id)}`,blue));
      row(p("Find more: room discover --with-review",blue));
      row(p(`APFS snapshots: ${a.snapshots ?? "unknown"}`,muted));
      if (a.cloud===null) row(p("iCloud quota unknown · uploads excluded",amber));
      for (const b of a.batches) {
        blank();
        const enabled=b.id==="models" ? policies.whisper?.mode==="automatic" && policies.diffusion?.mode==="automatic" :
          b.id==="desktop" ? policy.routes.some(r=>r.folder==="Desktop" && r.mode==="automatic") :
          policies[b.id as Job]?.mode==="automatic";
        title(clean(b.id),enabled?"Automatic · safety checks apply":clean(b.action));
        if (b.destination) row(p(clip(clean(b.destination),w),blue));
        if (b.noQuota) row(p(`${b.noQuota} excluded by iCloud quota`,amber));
        if (b.uncredited) row(p(clip(`${fmt(b.uncredited)} excluded · no confirmed private bytes`,w),amber));
        let text="";
        for (const word of clean(b.review).split(" ")) {
          if (text && text.length+word.length+1>w) { row(p(text,muted)); text=""; }
          text+=text ? ` ${word}` : word;
        }
        if (text) row(p(text,muted));
      }
    } else {
      if (!reviewError) row(p("First scan · estimates pending",blue));
      blank();
      title("Folder readings","Usage / budget");
      for (const b of home?.budgets ?? []) {
        const usage=b.used==null ? "Unavailable" : `${(b.background ?? b.error)==="scan timed out" ? "Last: " : ""}${fmt(b.used)} / ${fmt(b.limit)}`;
        split([p(clip(clean(b.name),w-usage.length-2))],[p(usage,muted)]);
      }
      row(p("Folder usage is not recoverable space.",quiet));
    }
  } else if (tab === 4) {
    title("Proposed rules", "Read only");
    row(p("examples/next.run.ts",blue),p("  ·  Not active",amber)); blank();
    if (notice || (home && proposalNeeded(home))) { row(...promptAction(w,notice)); blank(); }
    if (reviewError) row(p(reviewError,red));
    if (proposal) row(p(`Last scan · ${stamp(proposal.at)}${reviewing ? " · Refreshing…" : ""}`,muted));
    else if (reviewing) row(p("First scan · estimates pending",muted));
    if (proposal) {
      title("New monitors","Usage / budget");
      for (const m of proposal.monitors) {
        const value=m.used===null ? "Scan unavailable" : `${fmt(m.used)} / ${fmt(m.limit)}`;
        split([p(clean(m.name)), p(m.over && !small ? `   ${fmt(m.over)} over` : "",amber)], [p(value,m.over ? amber : blue,true)]);
      }
      blank();
      row(p("Test browsers overlap other folders.",muted));
      row(p("Budget overruns are not reclaimable bytes.",muted));
      blank(); rows.push(rule); blank();
      title("Older than 30 days","Allocated");
      for (const f of proposal.files)
        split([p(clean(f.name)),p(f.count!==null ? `  ·  ${f.count} files` : "  ·  unavailable",quiet)], [p(fmt(f.used),blue)]);
      blank();
      row(p("Review before archiving. Pinned and active files",muted));
      row(p("may be included in these size estimates.",muted));
      if (proposal.vm!==null) {
        blank(); rows.push(rule); blank();
        split([p("Colima VM",ink,true)], [p(`${fmt(proposal.vm)} allocated`,amber)]);
        row(p("Check volumes and backups separately.",muted));
      }
    }
  } else row(p("Reading free space…",muted));

  if (errors.status) dock=[rule,[p("Transfer status unavailable · r to retry",amber)]];
  const error = errors.status || errors.archive || errors.folders;
  const review=recovery ?? proposal;
  const refresh = error || (tab===5 ? (small?"h d w m":"h Hour   d Day   w Week   m Month") : tab===4 && review ? `Review ${time(review.at)}` :
    loading.has("archive") && !archive ? "Checking archive…" :
    loading.has("folders") ? (folders ? "Refreshing saved budgets…" : "Measuring budgets…") :
    audit ? `Audit ${time(audit.at)}` : "");
  const page = layout(rows,{width,height,tab,scroll,refresh,error:!!error,dock});
  limit=page.limit;
  scroll=page.scroll;
  panel.content=page.content;
}

function loadReview(force=false) {
  if (done || reviewing || reviewTimer) return;
  const last=recovery ?? proposal;
  if (!force && last && Date.now()-last.at<reviewAge) return;
  // Let the keypress paint before spawning a scanner. Rapid tabbing is free.
  reviewTimer=setTimeout(()=>{
    reviewTimer=undefined;
    if (!done && tab===4) startReview();
  },40);
}
function startReview() {
  reviewing=true;
  reviewError="";
  draw();
  const key=reviewKey(hasRecovery);
  const args=hasRecovery ? [fileURLToPath(new URL("./cli.ts",import.meta.url)),"recovery"] :
    [fileURLToPath(new URL("./examples/next.run.ts",import.meta.url))];
  const child=execFile(node,[...args,"--json"],{timeout:265_000},(err,out)=>{
    children.delete(child);
    if (done) return;
    try {
      if (err || key!==reviewKey(hasRecovery)) throw new Error("Scan failed or rules changed");
      if (hasRecovery) recovery=JSON.parse(out);
      else {
        const data:Review=JSON.parse(out);
        proposal=data;
        saveReview(key,{kind:"sample",data});
      }
    } catch {
      reviewError="Scan unavailable · r retry";
    }
    reviewing=false;
    draw();
  });
  children.add(child);
}

function refresh() {
  if (done) return;
  try {
    const previous = live?.latest;
    live = inspect(true);
    const sample=Date.now()-loggedAt>=60_000;
    if (sample) {
      loggedAt=Date.now();
      const available=live.free;
      setImmediate(()=>{recordSpace(available,loggedAt);loadTimeline();});
    }
    outcomes=results();receipts=results("cleanup");
    if(!editing) policies=rules();
    if (previous && previous.at !== live.latest?.at && live.latest?.outcome !== "working") refreshScan("archive");
    if (previous?.transfer?.id !== live.latest?.transfer?.id) frame=0;
    if (!journal || previous?.at!==live.latest?.at) {
      refreshJournal();
      if(!sample) setImmediate(loadTimeline);
    }
    errors.status="";
  } catch { errors.status="Status unavailable · r retry"; }
  draw();
}

function refreshScan(part: "archive" | "folders", force = false) {
  if (done || loading.has(part)) return;
  loading.add(part);
  const timeout = part === "folders" ? 240_000 : 180_000;
  const child=execFile(node,[scanner,part,force ? "fresh" : "cached","display"],{timeout},(err,out)=>{
    children.delete(child);
    if (done) return;
    try {
      if (err) throw err;
      const result = JSON.parse(out);
      if (part === "folders") folders=result;
      else archive=result;
      errors[part]="";
    } catch {
      errors[part]=`${part} unavailable · r retry`;
    }
    loading.delete(part);
    draw();
  });
  children.add(child);
}
function scan(force = false) {
  try { config=readFileSync(configPath,"utf8"); }
  catch { config="Config unavailable"; }
  if (force || !archive || Date.now()-archive.at>=300_000) refreshScan("archive");
  if (tab===4) loadReview(force);
  if (force || !priorFolders || Date.now()-priorFolders.at>=300_000) refreshScan("folders",force);
  draw();
}
// Watch the directory: progress.json is replaced by an atomic rename on every transition.
let changes: FSWatcher | undefined, pending: ReturnType<typeof setTimeout> | undefined;
const watchers:FSWatcher[]=[];
let inventoryTimer: ReturnType<typeof setTimeout> | undefined;
function queueInventory() {
  clearTimeout(inventoryTimer);
  inventoryTimer=setTimeout(()=>{
    if (loading.has("archive")) queueInventory();
    else if (!live?.latest?.transfer) refreshScan("archive");
  },150);
}
for (const folder of [...(policy.downloads ? ["Downloads"] : []), ...policy.routes.filter(r=>r.mode==="automatic").map(r=>r.folder)]) {
  try {
    const watcher=watch(join(homedir(),folder),(_,name)=>{
      if (!name || /\.(mov|mp4|zip)$/i.test(name)) queueInventory();
    });
    watcher.on("error",()=>watcher.close());
    watchers.push(watcher);
  } catch { /* Scheduled refreshes cover folders unavailable to the watcher. */ }
}
try {
  changes=watch(state,(_,name)=>{
    if(name?.startsWith("space-") && name.endsWith(".jsonl")) {
      if(Date.now()-loggedAt>500) setImmediate(loadTimeline);
      return;
    }
    if (name==="display-review.json") {
      const updated=savedReview(hasRecovery);
      if (updated?.kind==="recovery") recovery=updated.data;
      if (updated?.kind==="sample") proposal=updated.data;
      if (updated) { reviewError=""; if (tab===4 || tab===0) draw(); }
      return;
    }
    if (name==="display-archive.json") {
      archive=savedScreen("archive")?.data ?? archive;
      draw();
      return;
    }
    if(name==="display-folders.json") {
      folders=savedScreen("folders")?.data??folders;
      draw();
      return;
    }
    if (name && !["progress.json","budgets.json","paused-until","events.jsonl"].includes(name)) return;
    if (!name || name==="events.jsonl") journal=undefined;
    if (!pending) pending=setTimeout(()=>{pending=undefined;refresh();},4);
  });
  changes.on("error",()=>changes?.close());
} catch { /* A new installation may not have a state directory yet. */ }
const fast=setInterval(refresh,1000), slow=setInterval(scan,300000);
ui.on("destroy",()=>{
  reader?.terminate();
  changes?.close();clearTimeout(pending);
  for (const watcher of watchers) watcher.close();
  clearTimeout(inventoryTimer);
  clearTimeout(reviewTimer);
  done=true;clearInterval(fast);clearInterval(slow);clearInterval(pulse);clearTimeout(dismiss);
  for (const child of children) child.kill();
});
ui.on("resize",draw);
ui.keyInput.on("keypress",key=>{
  if(editing) {
    if(key.name==="escape" && confirm) confirm=false;
    else if(key.name==="escape" || key.name==="q"){editing=false;confirm=false;scroll=0;}
    else if(confirm && key.name==="y" && !key.ctrl && !key.meta) {
      const id=ids()[selected];
      try {
        toggle(id,hash(JSON.stringify(policies[id])));
        policies=rules();
        notice=`${jobs[id][0]} · ${policies[id]!.mode} next check`;
        refreshScan("archive");
      } catch {notice="Rule changed or unavailable · reopen Room";}
      confirm=false;editing=false;scroll=0;
    } else if(!confirm) {
      if(key.name==="up" || key.name==="k") selected=Math.max(0,selected-1);
      if(key.name==="down" || key.name==="j") selected=Math.min(ids().length-1,selected+1);
      if(key.name==="return" || key.name==="enter") confirm=true;
    }
    draw();return;
  }
  if(key.name==="a" && !key.ctrl && !key.meta && ids().length && [0,4].includes(tab)) {
    selected=0;editing=true;confirm=false;scroll=0;draw();return;
  }
  if (key.name==="q" || key.name==="escape") { ui.destroy();return; }
  if (key.name==="c" && !key.ctrl && !key.meta && live && [0,1,4].includes(tab)) {
    const view=currentView(live);
    if (!proposalNeeded(view)) return;
    try { copyPrompt(view); notice="Copied · Paste into your AI chat"; }
    catch { notice="Copy failed · Use room prompt"; }
    clearTimeout(dismiss);
    dismiss=setTimeout(()=>{notice="";draw();},3500);
    scroll=0;
    draw();
    return;
  }
  if(tab===5 && !key.ctrl && !key.meta) {
    if(Object.hasOwn(ranges,key.name)) {
      range=key.name as Range;focus=undefined;scroll=0;draw();return;
    }
    if(ledger && live && ["p","n","0"].includes(key.name)) {
      const {slots}=period(ledger,{at:Date.now(),free:live.free},range);
      const at=focus;
      focus=key.name==="0"?undefined:key.name==="p"?slots.findLast(s=>at==null || s<at):slots.find(s=>at==null || s>at);
      scroll=0;draw();return;
    }
  }
  if (key.name==="r") { journal=undefined;refresh();if(tab!==5) scan(true);return; }
  if (key.name==="up" || key.name==="k") scroll--;
  if (key.name==="down" || key.name==="j") scroll++;
  if (key.name==="home") scroll=0;
  if (key.name==="end") scroll=limit;
  if (key.name==="tab" || key.name==="left" || key.name==="right" || /^[1-6]$/.test(key.name)) {
    tab=/^[1-6]$/.test(key.name) ? Number(key.name)-1 : (tab+(key.name==="left" || key.shift ? tabs.length-1 : 1))%tabs.length;
    if (tab===4) loadReview();
    scroll=0;
  }
  draw();
});
refresh();scan();
