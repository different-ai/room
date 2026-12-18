import { day, hour, type Action, type Ledger, type Reading } from "./space-log.ts";
import { amber, blue, cells, clip, fmt, ink, line, mint, muted, p, quiet, spaces, type Row } from "./overview.ts";

export const ranges={h:hour,d:day,w:7*day,m:30*day};
export type Range=keyof typeof ranges;
const labels={h:"1h",d:"24h",w:"7d",m:"30d"};
const bucket={h:60_000,d:15*60_000,w:hour,m:6*hour};
const colors={clean:"#c7acff",archive:blue,compact:"#5fd2de",restore:amber};
const verbs={clean:"Clean",archive:"Archive",compact:"Compact",restore:"Restore"};
const digits=(n:number)=>String(n).padStart(2,"0");
function stamp(at:number,long:boolean) {
  const d=new Date(at);
  return long?`${d.getMonth()+1}/${d.getDate()}`:`${digits(d.getHours())}:${digits(d.getMinutes())}`;
}
const delta=(n:number)=>`${n>0?"+":n<0?"−":""}${fmt(Math.abs(n))}`;
export function period(ledger:Ledger, current:Reading, range:Range,focus?:number) {
  const start=current.at-ranges[range];
  const within=({at}:Reading|Action)=>at>=start && at<=current.at;
  const points=ledger.points.filter(within);
  if (points.at(-1)?.at===current.at) points.pop();
  points.push(current);
  const actions=ledger.actions.filter(within);
  const slots=[...new Set(actions.map(a=>Math.floor(a.at/bucket[range])*bucket[range]))];
  if(focus!=null && !slots.includes(focus)) focus=undefined;
  const groups=new Map<string,Action>();
  let cursor:number|undefined;
  for(const a of actions) {
    if(focus!=null && (a.at<focus || a.at>=focus+bucket[range])) continue;
    if(focus!=null) cursor=a.at;
    const key=`${a.type}:${a.source}`;
    const prev=groups.get(key);
    groups.set(key,{...a,count:a.count+(prev?.count??0),bytes:a.bytes+(prev?.bytes??0)});
  }
  const at=cursor;
  const nearest=at==null?undefined:points.reduce<Reading|undefined>((best,v)=>{
    const distance=Math.abs(v.at-at);
    return distance<=5*60_000 && (!best || distance<Math.abs(best.at-at)) ? v : best;
  },undefined);
  return {start,points,actions,slots,focus,cursor,nearest,change:points.length>1 ? current.free-points[0].free : null,
    groups:[...groups.values()].sort((a,b)=>b.bytes-a.bytes)};
}

// Two columns and four rows of dots per cell keep small changes visible.
// Never draw a path across a missing pair of five-minute check-ins.
function chart(data:ReturnType<typeof period>, goal:number, w:number,h:number) {
  const {points,actions}=data;
  const now=points.at(-1)!.at;
  const earliest=Math.min(points[0].at,actions[0]?.at??now);
  const start=Math.max(data.start,Math.min(now-10*60_000,earliest));
  const span=now-start,left=8,cols=w-left-1;
  const max=points.reduce((n,v)=>Math.max(n,v.free),goal);
  const top=Math.max(1,Math.ceil(max/1e9))*1e9;
  const bottom=points.reduce((n,v)=>Math.min(n,v.free),goal);
  const floor=Math.max(0,Math.floor((bottom-0.12*(top-bottom)-1e9)/1e9)*1e9);
  const x=(at:number)=>Math.round((at-start)/span*(2*cols-1));
  const cursor=data.cursor===undefined ? -1 : x(data.cursor)>>1;
  const y=(size:number)=>Math.round((top-size)/(top-floor)*(4*h-1));
  const mask=new Uint8Array(cols*h),edge=new Int16Array(cols).fill(-1);
  const bit=[1,2,4,64,8,16,32,128];
  function dot(x:number,y:number) {
    const col=x>>1;
    mask[(y>>2)*cols+col]|=bit[(x%2)*4+y%4];
    edge[col]=Math.max(edge[col],y>>2);
  }
  for (let i=0;i<points.length;i++) {
    const a=points[i],prev=points[i-1],ax=x(a.at),ay=y(a.free);
    dot(ax,ay);
    if(!prev || a.at-prev.at>11*60_000) continue;
    const px=x(prev.at),py=y(prev.free),steps=Math.max(ax-px,Math.abs(ay-py));
    for(let n=0;n<steps;n++) dot(Math.round(px+(ax-px)*n/steps),Math.round(py+(ay-py)*n/steps));
  }
  const rows:Row[]=[];
  const goalRow=y(goal)>>2;
  for (let j=0;j<h;j++) {
    const mark=j===goalRow || j===0 || j===h-1 || j===(h-1)/2;
    const value=j===goalRow ? goal : j===0 ? top : j===h-1 ? floor : (top+floor)/2;
    const label=mark?clip(`${Number((value/1e9).toFixed(1))}G`,left-1):"";
    const row:Row=[p(label.padStart(left-1)+" ",j===goalRow?amber:quiet)];
    for (let col=0;col<cols;col++) {
      const dots=mask[j*cols+col];
      const fill=edge[col]>=0 && edge[col]<j;
      const grid=mark && col%2===0;
      const char=dots?String.fromCodePoint(0x2800+dots):col===cursor?"┊":j===goalRow?"┄":grid?"·":" ";
      const color=col===cursor?amber:dots?mint:j===goalRow?"#b58b52":line;
      const bg=fill?(j-edge[col]===1?"#14342f":j-edge[col]<4?"#112822":"#101e1e"):undefined;
      const last=row.at(-1)!;
      if(row.length>1 && last[1]===color && last[3]===bg) last[0]+=char;
      else row.push(p(char,color,false,bg));
    }
    row.push(p(j===(y(points.at(-1)!.free)>>2)?"●":" ",mint,true));
    rows.push(row);
  }
  const bins=Array.from({length:cols},()=>({bytes:0,largest:0,color:quiet}));
  for (const a of actions) {
    const bar=bins[x(a.at)>>1];
    bar.bytes+=a.bytes;
    if(a.bytes>bar.largest) {bar.largest=a.bytes;bar.color=colors[a.type];}
  }
  const peak=Math.max(1,...bins.map(b=>b.bytes));
  rows.push([p("Actions ",muted),...bins.map((b,i)=>i===cursor?p("▲",amber,true):b.bytes ?
    p("▁▂▃▄▅▆▇█"[Math.round(7*Math.sqrt(b.bytes/peak))],b.color):p("─",line))]);
  const axis=Array(cols).fill(" ");
  const ticks=cols>=67 && (span<=day || span>=4*day)?4:2;
  for(let i=0;i<=ticks;i++) {
    const s=i===ticks?"now":stamp(start+span*i/ticks,span>day);
    const pos=Math.max(0,Math.min(cols-s.length,Math.round((cols-1)*i/ticks-s.length/2)));
    axis.splice(pos,s.length,...s);
  }
  rows.push([p(spaces(left)+axis.join(""),quiet)]);
  return rows;
}

export function timelineRows(ledger:Ledger,current:Reading,goal:number,range:Range,w:number,height:number,focus?:number,interactive=true) {
  const rows:Row[]=[];
  const pair=(a:Row,b:Row)=>{
    if(cells(a)+cells(b)+1>w) rows.push(a,b);
    else rows.push([...a,p(spaces(w-cells(a)-cells(b))),...b]);
  };
  const data=period(ledger,current,range,focus);
  const {change,points,groups,nearest}=data;
  focus=data.focus;
  const large=w>=72;
  const picker=(Object.keys(ranges) as Range[]).flatMap(k=>[
    p(large?` ${k} ${labels[k]} `:` ${k} `,k===range?"#0d1218":muted,k===range,k===range?mint:undefined)]);
  pair([p("Storage timeline",ink,true)],interactive?picker:[p(`Last ${labels[range]}`,mint,true)]);
  const since=stamp(points[0].at,current.at-points[0].at>=day);
  const trend=change===null ? "First reading" : `${delta(change)} since ${since}`;
  pair([p(`${fmt(current.free)} free`,mint,true),p("   "+trend,change!==null && change<0?amber:muted)],
    [p(`${fmt(goal)} goal`,amber)]);
  if(height>=27) rows.push([]);
  rows.push(...chart(data,goal,w,Math.max(4,Math.min(11,height-24))));
  const low=points.reduce((v,m)=>Math.min(v,m.free),Infinity);
  const high=points.reduce((v,m)=>Math.max(v,m.free),0);
  const sparse=points[0].at>(data.actions[0]?.at??current.at)+11*60_000 || points.some((v,i)=>i>0 && v.at-points[i-1].at>11*60_000);
  if(focus!=null) {
    pair([p(`▲ ${stamp(data.cursor!,false)}  ${groups.length===1?groups[0].source:"Last action"}`,amber,true)],
      [p(nearest?`${fmt(nearest.free)} free at ${stamp(nearest.at,false)}`:"No reading within 5 min",muted)]);
  } else {
    const below=high-current.free;
    pair([p(`Low ${fmt(low)}   High ${fmt(high)}`,muted)],
      [p(sparse?"Gaps = no readings":below>=1e9 && large?`${fmt(below)} below peak`:`${points.length} readings`,quiet)]);
  }
  if(height>=30) rows.push([]);
  rows.push([p("─".repeat(w),line)]);
  const start=focus==null?data.start:Math.max(data.start,focus);
  const end=focus==null || focus+bucket[range]>=current.at?"now":stamp(focus+bucket[range],false);
  const selected=focus==null?"Room actions":`${stamp(start,true)}  ${stamp(start,false)} – ${end}`;
  const hint=interactive && groups.length ? focus==null?"p / n  Inspect actions":"p / n  Move · 0  All":"";
  pair([p(selected,focus==null?ink:amber,true)],[p(hint,quiet)]);
  if (!groups.length) rows.push([p("No completed actions in this window.",muted)]);
  const barWidth=large?w-57:0;
  for(const g of groups) {
    const bar=g.bytes?Math.max(1,Math.round(barWidth*g.bytes/groups[0].bytes)):0;
    const count=g.count>1?` ×${g.count}`:"";
    const name=clip(g.source,(large?26:w-29)-count.length)+count;
    const left:Row=[p(stamp(g.at,focus==null && current.at-g.at>=day).padEnd(5)+"  ",quiet),p(verbs[g.type].padEnd(9),colors[g.type],true),
      p(name.padEnd(large?28:0),ink)];
    if(large) left.push(p("━".repeat(bar),colors[g.type]),p("─".repeat(barWidth-bar),line));
    pair(left,[p(fmt(g.bytes),ink,true)]);
  }
  if(groups.length) {
    rows.push([]);
    for(const text of ["Free space includes writes by other apps.","Archive: verified size · Clean: private bytes",
      ...(groups.some(g=>g.type==="compact")?["Compact: measured drop in disk allocation"]:[]),
      ...(groups.some(g=>g.type==="restore")?["Restore: bytes returned to this Mac"]:[])])
      rows.push([p(clip(text,w),quiet)]);
  }
  return rows;
}
