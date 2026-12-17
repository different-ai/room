import { createCliRenderer, TextRenderable } from "@opentui/core";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { recent, type Audit, type State } from "./audit.ts";
import { copyPrompt } from "./prompt.ts";
import { configName, configPath } from "./config.ts";
import type { Review } from "./examples/next.run.ts";
import { amber, blue, cells, clean, clip, fmt, ink, line, liveOverview, mint, moving, muted,
  overview, p, paper, promptAction, proposalNeeded, quiet, red, ruleRows, spaces, type Row } from "./overview.ts";
import { layout, contentWidth, tabs } from "./layout.ts";

const node = process.argv[2] || "node";
const cli = fileURLToPath(new URL("./cli.ts", import.meta.url));
const ui = await createCliRenderer({ backgroundColor: paper, screenMode: "alternate-screen", useMouse: false,
  consoleMode: "disabled", exitOnCtrlC: true, maxFps: 15 });
const panel = new TextRenderable(ui, { width:"100%", height:"100%", wrapMode:"none", selectable:false });
ui.root.add(panel);
const time = (s: number|string) => new Date(s).toTimeString().slice(0,8);
const reduceMotion = process.env.ROOM_REDUCE_MOTION === "1";
let pulse: ReturnType<typeof setInterval> | undefined, frame = 0;
let live: State | undefined, audit: Audit | undefined, proposal: Review | undefined;
let journal: ReturnType<typeof recent> | undefined;
let reviewing = false, reviewError = "";
let tab = 0, scroll = 0, limit = 0, scanning = false, polling = false, done = false;
let auditError = "", liveError = "";
let notice = "", dismiss: ReturnType<typeof setTimeout> | undefined;
let config = "";
const children = new Set<ReturnType<typeof execFile>>();

function draw() {
  if (done) return;
  const width = ui.width, height = ui.height;
  const home = live ? liveOverview(live,audit) : undefined;
  const animate = tab===0 && home && moving(home) && !liveError && !reduceMotion && width>=52 && height>=14;
  if (animate && !pulse) {
    pulse=setInterval(()=>{frame=(frame+1)%16;draw();},120);
  } else if (!animate && pulse) {
    clearInterval(pulse); pulse=undefined; frame=0;
  }
  if (width < 52 || height < 14) {
    panel.content = ` Room  /  ${live ? fmt(live.free)+" free" : "Connecting"}\n Enlarge to 52 × 14.  q Quit`;
    return;
  }
  const w = contentWidth(width), small = w < 72;
  const rows: Row[] = [];
  const pair = (left: Row, right: Row): Row => [...left,p(spaces(w-cells(left)-cells(right))),...right];
  const rule = [p("─".repeat(w),line)];
  const row = (...s: Row) => rows.push(s);
  const split = (left: Row,right: Row) => rows.push(pair(left,right));
  const title = (text: string,more = "") => split([p(text,ink,true)], [p(more,quiet)]);
  const blank = () => row();
  const logs = audit?.transfers;
  if (tab===0 && home) {
    rows.push(...overview(home,w,{interactive:true,height,frame:animate ? frame : undefined,notice}));
  } else if (tab === 1 && home) {
    rows.push(...ruleRows(home,audit,w,notice));
  } else if (tab === 2) {
    title("Archive history",logs ? `${logs.offDisk} off disk at audit` : "Loading…");
    const entries = journal ?? logs?.recent;
    if (entries) {
      if (logs) row(p(clip(`${fmt(logs.bytes)} off disk · ${logs.local} local · ${logs.review} to review`,w),muted));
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
  } else if (tab === 4) {
    title("Proposed rules", "Read only");
    row(p("examples/next.run.ts",blue),p("  ·  Not active",amber)); blank();
    if (notice || (home && proposalNeeded(home))) { row(...promptAction(w,notice)); blank(); }
    if (reviewError) row(p(reviewError,red));
    if (reviewing) row(p("Measuring folders and test profiles…",muted));
    if (proposal) {
      title("New monitors","Usage / budget");
      for (const m of proposal.monitors) {
        const value=m.used===null ? "Scan unavailable" : `${fmt(m.used)} / ${fmt(m.limit)}`;
        split([p(m.name), p(m.over && !small ? `   ${fmt(m.over)} over` : "",amber)], [p(value,m.over ? amber : blue,true)]);
      }
      blank();
      row(p("Test browsers overlap other folders.",muted));
      row(p("Budget overruns are not reclaimable bytes.",muted));
      blank(); rows.push(rule); blank();
      title("Older than 30 days","Allocated");
      for (const f of proposal.files)
        split([p(f.name),p(f.count!==null ? `  ·  ${f.count} files` : "  ·  unavailable",quiet)], [p(fmt(f.used),blue)]);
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

  const refresh = liveError || auditError || (tab===4 && proposal ? `Review ${time(proposal.at)}` : scanning ? "Checking…" : audit ? `Audit ${time(audit.at)}` : "");
  const page = layout(rows,{width,height,tab,scroll,refresh,error:!!(liveError||auditError)});
  limit=page.limit;
  scroll=page.scroll;
  panel.content=page.content;
}

function loadReview() {
  if (done || reviewing) return;
  reviewing=true;
  reviewError="";
  const path=fileURLToPath(new URL("./examples/next.run.ts",import.meta.url));
  const child=execFile(node,[path,"--json"],{timeout:240_000},(err,out)=>{
    children.delete(child);
    if (done) return;
    try {
      if (err) throw err;
      proposal=JSON.parse(out);
    } catch { reviewError="Proposal unavailable · r retry"; }
    reviewing=false;
    draw();
  });
  children.add(child);
}

function refresh(full = false) {
  if (done || (full ? scanning : polling)) return;
  if (full) {
    scanning=true;
    try { config=readFileSync(configPath,"utf8"); }
    catch { config="Config unavailable"; }
  } else polling=true;
  const child=execFile(node,[cli,...(full ? ["audit"] : []),"--json"],{timeout:full ? 90_000 : 5_000},(err,out)=>{
    children.delete(child);
    if (done) return;
    try {
      if (err) throw err;
      if (full) { audit=JSON.parse(out); auditError=""; }
      else {
        live=JSON.parse(out); liveError="";
        if (tab===2) journal=recent();
      }
    } catch {
      if (full) auditError="Audit unavailable · r retry";
      else liveError="Status unavailable · r retry";
    }
    if (full) scanning=false; else polling=false;
    draw();
  });
  children.add(child);
  if (full) draw();
}
const fast=setInterval(()=>refresh(),3000), slow=setInterval(()=>refresh(true),300000);
ui.on("destroy",()=>{
  done=true;clearInterval(fast);clearInterval(slow);clearInterval(pulse);clearTimeout(dismiss);
  for (const child of children) child.kill();
});
ui.on("resize",draw);
ui.keyInput.on("keypress",key=>{
  if (key.name==="q" || key.name==="escape") { ui.destroy();return; }
  if (key.name==="c" && !key.ctrl && !key.meta && live && [0,1,4].includes(tab)) {
    const view=liveOverview(live,audit);
    if (!proposalNeeded(view)) return;
    try { copyPrompt(view); notice="Copied · Paste into your AI chat"; }
    catch { notice="Copy failed · Use room prompt"; }
    clearTimeout(dismiss);
    dismiss=setTimeout(()=>{notice="";draw();},3500);
    scroll=0;
    draw();
    return;
  }
  if (key.name==="r") { if (tab===4) loadReview();refresh();refresh(true);return; }
  if (key.name==="up" || key.name==="k") scroll--;
  if (key.name==="down" || key.name==="j") scroll++;
  if (key.name==="home") scroll=0;
  if (key.name==="end") scroll=limit;
  if (key.name==="tab" || key.name==="left" || key.name==="right" || /^[1-5]$/.test(key.name)) {
    tab=/^[1-5]$/.test(key.name) ? Number(key.name)-1 : (tab+(key.name==="left" || key.shift ? tabs.length-1 : 1))%tabs.length;
    if (tab===4 && !proposal) loadReview();
    if (tab===2) refresh();
    scroll=0;
  }
  draw();
});
refresh();refresh(true);
