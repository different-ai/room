import { StyledText, fg, bg, bold, type TextChunk } from "@opentui/core";
import { amber, cells, clip, ink, line, muted, p, paper, quiet, red, spaces, type Row } from "./overview.ts";

export const tabs = ["Overview","Rules","Activity","Config","Review","Timeline"];
export const contentWidth = (width:number) => Math.min(width - (width < 80 ? 4 : 8),116);

export function layout(rows:Row[], view:{
  width:number; height:number; tab:number; scroll:number; refresh:string; error?:boolean;
  dock?:Row[];
}) {
  const {width,height,tab,refresh} = view;
  const w=contentWidth(width), small=w<72, inset=Math.floor((width-w)/2);
  const pair = (left: Row, right: Row): Row => [...left,p(spaces(w-cells(left)-cells(right))),...right];
  const rule = [p("─".repeat(w),line)];
  const header: Row[] = [], nav: Row = [];
  if (height>=32) header.push([]);
  (w<70 ? ["Home","Rules","Log","Code","Plan","Time"] : tabs).forEach((name,i) => {
    if (i) nav.push(p(w<58?"":w<84?" ":"   "));
    nav.push(p(w<58?` ${i+1}${name} `:` ${i+1} ${name} `,i===tab ? paper : muted,i===tab,i===tab ? amber : undefined));
  });
  header.push(small || cells(nav)+10>w ? nav : pair([p("◢","#fb782d"),p("◤",amber),p(" ROOM",ink,true)],nav),rule);
  if (height>=22) header.push([]);
  const dock = view.dock ?? [];
  const room = Math.max(1,height-header.length-2-dock.length);
  const limit = Math.max(0,rows.length-room);
  const scroll = Math.max(0,Math.min(view.scroll,limit));
  const shown = [...header,...rows.slice(scroll,scroll+room)];
  while (shown.length < height-2-dock.length) shown.push([]);
  shown.push(...dock);
  const keys = `${limit ? "↑↓ Scroll   " : ""}r Refresh   q Quit`;
  shown.push(rule,pair([p(keys,muted)],[p(clip(refresh,Math.max(1,w-keys.length-1)),view.error ? red : quiet)]));
  const chunks: TextChunk[] = [];
  for (const [i,r] of shown.entries()) {
    chunks.push(fg(ink)((i ? "\n" : "") + spaces(inset)));
    let left=w;
    for (const [s,c,strong,fill] of r) {
      if (!s || left<=0) continue;
      const str=clip(s,left);
      let chunk=fg(c)(str);
      if (strong) chunk=bold(chunk);
      if (fill) chunk=bg(fill)(chunk);
      chunks.push(chunk);
      left -= str.length;
    }
  }
  return { content:new StyledText(chunks), scroll, limit };
}
