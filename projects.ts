import { execFileSync } from "node:child_process";
import { closeSync, constants, mkdirSync, openSync, fsyncSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { file, save } from "./storage.ts";
import type { Event, Item } from "./engine.ts";
import type { Folder } from "./actions.ts";

export const isProject=(folder?:Folder):folder is "Cap"|"Ableton"=>folder==="Cap" || folder==="Ableton";
export function projectAction(action:string,folder:Folder,data:object={}) {
  const result=JSON.parse(execFileSync("/usr/bin/python3",["-B",join(import.meta.dirname,"projects.py")],{
    input:JSON.stringify({action,folder,...data}),encoding:"utf8",stdio:"pipe",timeout:action==="finish"?undefined:600_000,
  }));
  if(result.error) throw new Error(result.error);
  return result;
}
export function projects(folder:"Cap"|"Ableton",hours:number):Item[] {
  const key=folder.toLowerCase();
  try {
    const items:Item[]=projectAction("inventory",folder,{hours});
    save(file(`result-${key}.json`),JSON.stringify({at:Date.now(),items:items.filter(i=>!i.conflict).length}));
    return items;
  } catch(e) {
    save(file(`result-${key}.json`),JSON.stringify({at:Date.now(),error:String(e).includes("Close "+folder) ?
      `Close ${folder} first` : "Cannot verify projects"}));
    throw e;
  }
}
export function stage(folder:Folder) {
  const dir=file(`staging/${folder}`);
  mkdirSync(dir,{recursive:true,mode:0o700});
  return dir;
}
export function recordProject(row:Event,event:"restored"|"released") {
  const fd=openSync(file("events.jsonl"),constants.O_WRONLY|constants.O_APPEND|constants.O_NOFOLLOW);
  try {
    writeFileSync(fd,JSON.stringify({...row,event,at:new Date().toISOString()})+"\n");
    fsyncSync(fd);
  } finally {closeSync(fd);}
}
