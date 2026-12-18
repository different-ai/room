import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { file, free, init, lock, reserved, save } from "./storage.ts";
import { rules } from "./jobs.ts";
import { paused } from "./engine.ts";
import { recordSpace } from "./space-log.ts";

export function maintain(target:number,apply=false) {
  init();
  return apply ? lock("lock",fd=>execute(target,true,fd)) : execute(target,false);
}
function execute(target:number,apply:boolean,fd?:number) {
  const report=[];
  for(const kind of ["temp","whisper","diffusion","browser"] as const) {
    const options=rules()[kind];
    if (!options || (apply && options.mode!=="automatic")) continue;
    if (apply && (paused() || free()>=target+reserved())) break;
    const input=JSON.stringify({kind,options,target:target+reserved()});
    let result;
    try {
      const raw=execFileSync("/usr/bin/python3",["-B",join(import.meta.dirname,"clean.py"),apply?"--apply":"--preview"],
        {input,encoding:"utf8",stdio:fd===undefined?"pipe":["pipe","pipe","pipe",fd]});
      result=JSON.parse(raw);
    } catch { result={kind,error:"Scan busy or unavailable",at:Date.now()}; }
    if(apply) {
      if (result.items) recordSpace(result.free,result.at,result);
      save(file(`result-${kind}.json`),JSON.stringify(result));
      if (result.items) save(file(`cleanup-${kind}.json`),JSON.stringify(result));
    }
    report.push(result);
  }
  return report;
}
