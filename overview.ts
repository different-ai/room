import { activity, runProgress, type Audit, type State } from "./audit.ts";
import { capacity } from "./quota.ts";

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
  budgets: readonly { name:string; used?:number|null; limit?:number|null }[];
  route?: Audit["route"];
  checking?: boolean;
};

type Scan = Pick<Audit,"at"|"eligible"|"cloud"|"fit"|"route"|"budgets">;
export function liveOverview(s: State, audit?: Scan): Overview {
  // A finished batch can be newer than the last folder scan. Don't put its files back in the locker.
  const run = s.latest;
  const newer = run && run.target===s.target && audit && Date.parse(run.at)>audit.at && s.mode==="target";
  const pending = run?.outcome === "working" || (newer && run.potential!=null)
    ? run.potential ?? null : audit ? audit.eligible : s.recoverable;
  const estimate = capacity(s.gap,pending,audit?.cloud ?? null,audit?.fit?.skipped ? audit.fit.recoverable : undefined);
  return { ...s, ...estimate, activity:activity(s), progress:runProgress(s), route:audit?.route,
    budgets:audit?.budgets ?? s.budgets, checking:!audit };
}

export function moving(a: Overview) {
  return a.activity === "Archiving" && a.progress?.inFlight === true;
}

export function promptAction(width:number, notice?:string): Row {
  if (notice) return [p(clip(notice,width),notice.startsWith("Copied") ? mint : amber,true)];
  return [p("[c] ",blue,true),p(width>=54 ? "Copy prompt to find more space and draft new rules" :
    "Copy prompt to find more space",blue)];
}

// This pulse shows direction, not byte progress. The counters come from verified transfers.
function track(frame: number | undefined): Row {
  if (frame === undefined) return [p(" → ",muted)];
  const index = frame % 16;
  const parts: Row = [p(" ")];
  for (let i=0; i<12; i++) {
    const trail = index-i;
    parts.push(trail === 0 ? p("━",mint) : trail === 1 ? p("━","#459c84") :
      trail === 2 ? p("━","#305f55") : p("─",line));
  }
  return [...parts,p("→ ",mint)];
}

const steel = "#536475", border = "#3d4f5f";
const glow = ["#eeb15c", "#ffcf82", "#fff3c8", "#ffcf82", "#eeb15c"];

function forecast(a: Overview, space:number) {
  if (!a.gap) return "Target met";
  if (a.route===null) return "No archive rule";
  if (a.maximum===null) return a.checking ? "Checking recovery…" : a.bound;
  if (!a.maximum) return a.bound==="iCloud capacity" ? "No files fit in iCloud" : "No eligible files";
  if (a.activity==="Blocked") return "Transfers blocked";
  if (!a.residual) return space>=34 ? "Current rules could reach the goal" : "Goal within reach";
  const total = fmt(a.free+a.maximum);
  const long = `Up to ${total} with these rules`;
  return long.length<=space ? long : `Up to ${total} free`;
}

function locker(a: Overview, width:number, frame?:number) {
  const goal = a.target + a.reserved;
  const possible = a.route===null ? 0 : a.maximum;
  const short = a.route===null ? a.gap : a.residual;
  // Round the two boundaries, never round an unmet goal up to 100%.
  const slots = (bytes:number) => bytes>=goal ? 100 : Math.min(99,Math.round(100*bytes/goal));
  const open = slots(a.free);
  const arrows = slots(a.free+(possible ?? 0))-open;
  const wide = width>=68;
  const boxWidth = wide ? 43 : 24;
  const gutter = width>=80 ? 3 : 2;
  const room = width-boxWidth-gutter;
  const unit = goal%1e9===0 ? `${fmt(goal/100)} per slot` : "1% per slot";
  const measure = (symbol:string, color:string, n:number, label:string, compact:string):Row => {
    const value=fmt(n).padStart(8);
    const prefix=symbol+(room>=34 ? "  " : " ");
    const gap=room>=34 ? "   " : " ";
    const name=prefix.length+value.length+gap.length+label.length<=room ? label : compact;
    return [p(prefix,color,true),p(value,symbol==="■" ? ink : color,true),p(gap+name,symbol==="■" ? ink : muted)];
  };
  const note = a.gap && a.bound==="iCloud capacity" && possible ? "Limited by iCloud"
    : a.gap && a.mode==="daily" && possible ? "Daily limit applies" : "";
  const legend:Row[] = [
    [p(`Keep ${fmt(a.target)} free`,ink,true)],
    [p(forecast(a,room),!a.gap ? mint : muted)],
    a.reserved ? [p(`+ ${fmt(a.reserved)} reserved`,quiet)] : [],
    measure("□",mint,a.free,"Free now","Free"),
    possible ? measure("↑",amber,possible,"Eligible for iCloud","Eligible") : [],
    a.gap ? measure("■",steel,short ?? a.gap,short===null ? "Short now" : "Still needed","Short") : [],
    note ? [p(note,amber)] : [],
  ];
  const grid:Row[]=[[p("╭─ ",border),p(unit,quiet),p(" "+"─".repeat(boxWidth-unit.length-5)+"╮",border)]];
  const space=wide ? " " : "";
  for (let start=0;start<100;start+=20) {
    const inRow=(end:number)=>Math.min(20,Math.max(0,end-start));
    const empty=inRow(open), end=inRow(open+arrows);
    const row:Row=[p("│ ",border),p(("□"+space).repeat(empty),mint)];
    for (let i=empty;i<end;i++) {
      const delay=Math.round(10*(start+i-open)/Math.max(1,arrows-1));
      const color=frame===undefined ? amber : glow[frame-delay] ?? "#ce9955";
      row.push(p("↑"+space,color,true));
    }
    row.push(p(("■"+space).repeat(20-end),steel),p(wide ? "│" : " │",border));
    grid.push(row);
  }
  grid.push([p("╰"+"─".repeat(boxWidth-2)+"╯",border)]);
  return { rows:grid.map((row,i)=>[...row,p(spaces(gutter)),...legend[i]]), inset:boxWidth+gutter };
}

export function overview(a: Overview, width: number, options: { frame?:number; height?:number; interactive?:boolean; notice?:string } = {}) {
  const rows: Row[] = [];
  const add = (...parts: Row) => rows.push(parts);
  const pair = (left: Row, right: Row) => {
    if (cells(left)+cells(right)+2 > width) { add(...left); add(...right); }
    else add(...left,p(spaces(width-cells(left)-cells(right))),...right);
  };
  const height=options.height ?? 0;
  const section = () => {
    if (height>=26) add();
    if (options.interactive) add(p("─".repeat(width),line));
    if (height>=24 || !options.interactive) add();
  };
  const title = (text:string) => p(text,ink,true);
  pair([title("Folder budgets")],[p("Monitor only",quiet)]);
  if (height>=22) add();
  const label = Math.min(18,Math.max(10,...a.budgets.map(b => b.name.length+2)));
  for (const b of a.budgets) {
    const name = clip(clean(b.name),label-1).padEnd(label);
    if (b.used == null || !b.limit) {
      pair([p(name)],[p(a.checking ? "Checking…" : "Unavailable",quiet)]);
      continue;
    }
    const ratio = b.used/b.limit;
    const percent = `${Math.round(100*ratio)}%`;
    const size = `${fmt(b.used)} / ${fmt(b.limit)}`;
    const color = ratio>1 ? red : ratio>=.8 ? amber : blue;
    const length = Math.max(0,width-label-31);
    const filled = Math.min(length,Math.round(length*ratio));
    const bar = length>=8 ? [p("━".repeat(filled),color),p("─".repeat(length-filled),line)] : [];
    pair([p(name),...bar],[p(size,muted),p(percent.padStart(7),color,true)]);
  }
  if (!a.budgets.length) add(p(a.checking ? "Checking folders…" : "No budgets configured",quiet));

  section();
  const active = moving(a);
  const frame = active ? options.frame : undefined;
  const view = locker(a,width,frame);
  rows.push(...view.rows);
  if (options.notice || proposalNeeded(a)) {
    if (options.interactive) {
      const inset=width-view.inset>=34 ? view.inset : 0;
      add(p(spaces(inset)),...promptAction(width-inset,options.notice));
    } else add(p("Find more space and draft new rules: room prompt --copy",blue));
  }

  section();
  const status = active ? "Active" : a.activity === "Archiving" ? "Rechecking space" : a.activity;
  const route: Row = a.route === null ? [] : [p("Downloads"),...track(frame),p("iCloud")];
  const age = a.route?.age.replace(/^(\d+)d$/,"$1 days").replace(/^(\d+)h$/,"$1 hours");
  const left = [p(`● ${status}   `,active ? mint : muted,true),...route];
  if (age && (width>=72 || !options.interactive)) pair(left,[p(`Videos older than ${age}`,quiet)]);
  else add(...left);
  if (a.progress) {
    const {completed,total,transferred} = a.progress;
    add(p(`${completed} of ${total} videos moved`,ink),p(`  ·  ${fmt(transferred)}`,muted));
  }
  return rows;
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
    pair("Archive old videos",a.activity,a.activity==="Archiving" ? mint : amber);
    note(`${route.from} → ${route.to}`);
    note(`${route.files.join("  ")}  ·  older than ${route.age}  ·  skip pinned`,blue);
    note(`${audit.count ?? "?"} eligible · ${fmt(audit.eligible)} · ${fmt(audit.cloud)} left in iCloud`);
    if (audit.fit?.skipped) note(`${audit.fit.skipped} files exceed remaining quota`,amber);
    if (transfers.review) note(`${transfers.review} transfers need review`,amber);
    if (transfers.local) note(`${transfers.local} archived files are back on this Mac`);
  } else note("No live archive rule",amber);
  if (audit.budgets.length) rows.push([], [p("─".repeat(width),line)], []);
  for (const b of audit.budgets) {
    pair(b.name,`Monitor · ${b.status}`,b.status==="Within budget" ? blue : amber);
    note(`${fmt(b.used)} / ${fmt(b.limit)}  ${b.source}`);
    if (b.background==="access denied") {
      note(b.used===null ? "macOS blocked access to this folder." :
        "Measured here. macOS blocked the background scan.",b.used===null ? amber : quiet);
    } else if (b.background==="scan unavailable") note("Background scan unavailable.",amber);
    rows.push([]);
  }
  return rows;
}

export function printOverview(a: Audit) {
  return overview(a,72).map(row=>row.map(([text])=>text).join("").trimEnd()).join("\n");
}
