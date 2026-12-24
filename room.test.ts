import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Room, Local, Apple } from "./room.ts";
import { plan } from "./plan.ts";
import policy from "./examples/studio.ts";
import { headroom } from "./service.ts";
import simple from "./simple.ts";
import { room, Room as Live } from "./policy.ts";
import { decide, legacy, select, untilLimit, type Item } from "./engine.ts";
import { capacity, fitQuota } from "./quota.ts";
import { discoveryPlan, project, reviewRecovery, type Recovery } from "./recovery.ts";
import { growth, sample } from "./growth.ts";
import { activity, type State } from "./audit.ts";
import { cells, liveOverview, overview, overviewPanels, proposalNeeded, transferStage, type Row } from "./overview.ts";
import { spacePrompt } from "./prompt.ts";
import { execFileSync, spawnSync } from "node:child_process";
import {validateRules} from "./jobs.ts";
import { collect, day, hour, type Ledger } from "./space-log.ts";
import { period, timelineRows } from "./timeline.ts";

test("management rules have fixed scopes, age floors and a whole-queue cloud reserve",()=>{
  assert.throws(()=>validateRules({temp:{mode:"automatic",hours:71}}));
  assert.throws(()=>validateRules({browser:{mode:"automatic",hours:48,repo:"~/../other"}}));
  assert.throws(()=>validateRules({zips:{mode:"automatic",hours:720,batch:0}}));
  assert.throws(()=>validateRules(JSON.parse('{"temp":{"mode":"automatic","hours":72,"root":"~"}}')));
  assert.equal(validateRules({temp:{mode:"review",hours:72}}).temp?.mode,"review");
  assert.deepEqual(fitQuota([{bytes:3e9,allocated:3e9},{bytes:1e9,allocated:1e9,folder:"ZIPs"}],12e9,true),
    {recoverable:1e9,skipped:1});
});

test("cleanup guards, package verification and restore are enforced on disposable fixtures",()=>{
  execFileSync("/usr/bin/python3",["-B",join(import.meta.dirname,"maintenance_test.py")],{stdio:"pipe"});
});

test("first setup plans against existing folders without enabling transfers or replacing a personal policy", t => {
  const home = mkdtempSync(join(tmpdir(), "room-setup-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const cwd = join(home, "Room checkout");
  mkdirSync(join(cwd, "examples"), { recursive: true });
  for (const name of readdirSync(import.meta.dirname)) {
    if (name.endsWith(".ts") && name !== "room.local.ts")
      copyFileSync(join(import.meta.dirname, name), join(cwd, name));
  }
  copyFileSync(new URL("./examples/macbook.ts", import.meta.url), join(cwd, "examples/macbook.ts"));
  mkdirSync(join(home, "Downloads"));
  const video = join(home, "Downloads", "keep.mov");
  writeFileSync(video, "untouched");
  symlinkSync(join(home, "Downloads"), join(home, "Movies"));
  const opts = { cwd, env: { ...process.env, HOME: home }, encoding: "utf8" } as const;
  const cli = (...args: string[]) => execFileSync(process.execPath, ["cli.ts", ...args], opts);
  const local = join(cwd, "room.local.ts");
  const service = join(home, "Library/LaunchAgents/local.room.monitor.plist");
  assert.match(cli("setup"), /AGENTS\.md/);
  assert.equal(existsSync(local), false);
  assert.notEqual(spawnSync(process.execPath, ["cli.ts","init","--keep-free","0 GB"], opts).status, 0);
  assert.equal(existsSync(local), false);
  cli("init", "--keep-free", "75 GB");
  const source = cli("config");
  assert.equal(source, readFileSync(local, "utf8"));
  assert.doesNotMatch(source, /archive|iCloud/);
  const { rows } = JSON.parse(cli("plan", "--json"));
  assert.equal(rows[0].target, 75e9);
  assert.deepEqual(rows.slice(1).map((r: {name:string}) => r.name), ["Downloads"]);
  assert.equal(rows[1].count, 1);
  assert.equal(existsSync(service), false);
  assert.equal(readFileSync(video, "utf8"), "untouched");
  assert.notEqual(spawnSync(process.execPath, ["cli.ts","init"], opts).status, 0);
  assert.equal(readFileSync(local, "utf8"), source);
  writeFileSync(local, "throw new Error('bad personal config')");
  assert.notEqual(spawnSync(process.execPath, ["cli.ts","plan"], opts).status, 0);
  rmSync(local);
  mkdirSync(join(home, "Library/LaunchAgents"), {recursive:true});
  writeFileSync(service, "existing");
  assert.notEqual(spawnSync(process.execPath, ["cli.ts","init"], opts).status, 0);
  assert.equal(existsSync(local), false);
});

test("Review reopens a summary without loading the plan and rejects changed or broken data", t=>{
  const home=mkdtempSync(join(tmpdir(),"room-review-"));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  mkdirSync(join(home,"examples"));
  for (const name of ["review-cache.ts","room.ts","storage.ts","recovery.ts","recovery.py"])
    copyFileSync(join(import.meta.dirname,name),join(home,name));
  writeFileSync(join(home,"recovery.local.ts"),`throw new Error("must not evaluate the proposal")`);
  writeFileSync(join(home,"examples/next.run.ts"),"");
  execFileSync(process.execPath,["--input-type=module","-e",`
    import assert from "node:assert/strict";
    import {writeFileSync,readFileSync} from "node:fs";
    import {file} from "./storage.ts";
    import {reviewKey,saveReview,savedReview} from "./review-cache.ts";
    const key=reviewKey(true);
    const batch={id:"videos",name:"Movies",action:"Archive manually",review:"Check",count:2,potential:5e9};
    const data={at:Date.now()-600000,available:1e9,projected:6e9,target:10e9,upload:5e9,batches:[batch]};
    const path=file("display-review.json");
    saveReview(key,{kind:"recovery",data});
    assert.deepEqual(savedReview(true).data,data);
    assert.equal(savedReview(false),undefined);
    batch.selected=[{path:"private.mov"}];
    saveReview(key,{kind:"recovery",data});
    assert(!readFileSync(path,"utf8").includes("private.mov"));
    writeFileSync("examples/next.run.ts","// new selection");
    assert.equal(savedReview(true),undefined);
    saveReview(key,{kind:"recovery",data:{...data,batches:[]}});
    assert.equal(savedReview(true),undefined);
    writeFileSync(path,JSON.stringify({key:reviewKey(true),kind:"recovery",data:{...data,batches:[null]}}));
    assert.equal(savedReview(true),undefined);
  `],{cwd:home,env:{...process.env,HOME:home}});
});

test("growth uses comparable hourly readings only, and expires history after seven days", () => {
  const h=3600_000;
  const r=(t:number,used:number)=>({source:"builds",measuredAt:t*h,used});
  const history=sample({},[r(1,10),r(1.5,99),r(2,30),{...r(3,100),error:"scan timed out"},r(4,15)],4*h);
  assert.deepEqual(growth(history,r(5,20)),{from:h,to:5*h,delta:10,intervals:3,increases:2});
  assert.equal(growth(history,{...r(5,20),source:"other"}),null);
  assert.equal(growth(history,{...r(5,20),error:"scan timed out"}),null);
  assert.deepEqual(sample(history,[],173*h),{});
});

test("discovery preserves narrower rules and shares quota without counting uncredited storage", () => {
  const config=discoveryPlan({keepFree:100e9,cloudReserve:"10 GB",steps:[
    {id:"zips",name:"Zips",kind:"file",root:"~/Downloads",pattern:"*.zip",after:"60d",to:"Room/Zip",review:"Check references"},
  ]},["*.mov","*.mp4"]);
  const extra=config.steps[1];
  assert.deepEqual(extra.kind==="file" && extra.omit,["*.mov","*.mp4","*.zip"]);
  const item=(path:string)=>({path,logical:1e9,private:9e8,parts:[]});
  const report=project({...config,steps:config.steps.slice(0,2)},{
    zips:{items:[item("film.zip")],excluded:{}},
    "discover-downloads":{items:[item("secret.WAV"),item("second.wav")],excluded:{},groups:{".wav":5e9},uncredited:5e9},
  },1e9,0,12e9,1);
  assert.equal(report.projected,2.8e9);
  assert.equal(report.batches[1].noQuota,1);
  assert.deepEqual(report.batches[1].groups,[{pattern:"*.wav",count:1,potential:9e8,uncredited:5e9}]);
});

test("review charges whole packages across batches and never spends the iCloud reserve", () => {
  const step = {kind:"package",root:"~/Movies",pattern:"*.cap",to:"Room/Projects",after:"30d",review:"Test a restore"} as const;
  const config:Recovery = {keepFree:100e9,cloudReserve:"10 GB",steps:[
    {id:"models",name:"Models",kind:"reinstall",paths:["~/Models"],after:"30d",review:"Check availability"},
    {...step,id:"movies",name:"Movies"},
    {...step,id:"other",name:"Other",root:"~/Other"},
  ]};
  const item = (logical:number,physical:number) => ({path:"private",private:physical,logical,parts:[]});
  const scans = {
    models:{items:[item(2e9,1e9)],excluded:{}},
    movies:{items:[item(2e9,1e8),item(5e8,4e8)],excluded:{}},
    other:{items:[item(1e8,1e8)],excluded:{}},
  };
  const result=project(config,scans,10e9,1e9,10.5e9);
  assert.equal(result.upload,5e8);
  assert.equal(result.projected,11.4e9);
  assert.equal(result.shortfall,89.6e9);
  assert.deepEqual(result.batches.map(b=>b.noQuota),[0,1,1]);
  const offline=project(config,scans,10e9,0,null);
  assert.equal(offline.upload,0);
  assert.equal(offline.projected,11e9);
  assert.throws(()=>reviewRecovery(config,["--apply"]),/No apply mode/);
  assert.throws(()=>reviewRecovery({...config,steps:[{...step,id:"movies",name:"Movies",after:"1d"}]},[]),/protection floor/);
});

test("live stacks bind the disk and iCloud references, and reject unsupported transfer routes", () => {
  const build = (path: string, folder: string) => Live.run("Test", function* () {
    const disk = yield* Local.Disk("Home", { keepFree: "75 GB" });
    const destination = yield* Apple.iCloud("Vault", { folder });
    yield* disk.archive("Exports", {
      from: Local.files([path], ["*.mov"]), to: destination, after: "60d",
      skip: file => file.name.startsWith("keep-"),
    });
  });
  const config = build("~/Downloads","Room/Downloads");
  assert.equal(config.keepFree, 75e9);
  assert.equal(config.downloads?.olderThan,"60d");
  assert.equal(config.downloads?.skip?.({name:"keep-film.mov",ageDays:80,pinned:false}),true);
  assert.deepEqual(config.patterns,["*.mov"]);
  assert.throws(() => build("~/Desktop","Room/Downloads"), /Only Downloads/);
  assert.throws(() => build("~/Downloads","Other"), /Only Downloads/);
  assert.throws(() => Live.run("Unbound",function* () {
    const disk = yield* Local.Disk("Home",{keepFree:"50 GB"});
    const vault = yield* Apple.iCloud("Vault",{folder:"Room/Downloads"});
    yield* disk.archive("Clips",{from:Local.files(["~/Downloads"],["*.mov"]),to:{...vault},after:"30d"});
  }), /Declare the destination/);
});

test("a budget archive is bounded by source, type, age, private storage and quota",()=>{
  function build(path:string,mode="review",after="30d",pattern="*.mov") {
    return Live.run("Test",function*(){
      const disk=yield* Local.Disk("Home",{keepFree:"100 GB"});
      yield* disk.budget("Clips",{path,limit:"15 GB",onOver:{
        kind:"archive",mode:mode as "review",after:after as "30d",files:[pattern as "*.mov"],minimum:"50 MB",
      }});
    });
  }
  for (const path of ["~/Downloads","~/Desktop/*","~/Desktop/Other","~/Library","/tmp"])
    assert.throws(()=>build(path),/Budget archives/);
  assert.throws(()=>build("~/Desktop","auto"),/Budget archives/);
  assert.throws(()=>build("~/Desktop","automatic","29d"),/Budget archives/);
  assert.throws(()=>build("~/Desktop","automatic","30d","*"),/Budget archives/);
  const [route]=build("~/Movies").routes;
  assert.equal(route.mode,"review");
  assert.equal(route.to,"iCloud Drive/Room/Movies");
  assert.equal(route.minimum,50e6);
  const files:Item[]=[1,2,3].map(i=>({folder:"Movies",name:`${i}.mov`,bytes:2e9,allocated:1e9,lastUsed:i,identity:`id-${i}`,conflict:false}));
  assert.equal(untilLimit(files,0).length,0);
  assert.equal(untilLimit(files,1.1e9).length,2);
  assert.deepEqual(fitQuota(files,13e9),{recoverable:1e9,skipped:2});
});

test("a target check uses only opted-in over-budget folders and restores to the journaled source",t=>{
  const home=mkdtempSync(join(tmpdir(),"room-routes-"));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const cwd=join(home,"checkout");
  mkdirSync(cwd);
  for (const name of ["room.ts","policy.ts","actions.ts","config.ts","engine.ts","storage.ts","plan.ts","quota.ts","jobs.ts","projects.ts","space-log.ts"])
    copyFileSync(join(import.meta.dirname,name),join(cwd,name));
  // In this isolated checkout the native boundary records calls. No iCloud access.
  writeFileSync(join(cwd,"native.ts"),`export const swiftSource="unused",nativePath=()=>import.meta.dirname+"/fixture";`);
  writeFileSync(join(cwd,"fixture"),`#!/usr/bin/env node
    const fs=require("node:fs");
    const [action,folder]=process.argv.slice(2);
    const request=JSON.parse(fs.readFileSync(0,"utf8"));
    fs.appendFileSync("requests",action+":"+folder+"\\n");
    if(action==="inventory") console.log(JSON.stringify(["first.mov","next.mov","keep.mov","skip.mp4"].map((name,i)=>({
      name,lastUsed:10+i,identity:name,bytes:1100000,allocated:1100000,conflict:false
    }))));
    if(action==="move") {
      fs.appendFileSync(process.env.HOME+"/Library/Application Support/Room/events.jsonl",JSON.stringify({
        id:request.id,event:"released",folder,name:request.item.name,bytes:request.item.bytes
      })+"\\n");
      fs.truncateSync(process.env.HOME+"/"+folder+"/filler",0);
    }
  `,{mode:0o700});
  const quota=join(cwd,"quota.ts");
  writeFileSync(quota,readFileSync(quota,"utf8").replace("export function quota() {","export function quota() { return 50e9;"));
  for (const folder of ["Desktop","Movies"]) {
    mkdirSync(join(home,folder));
    writeFileSync(join(home,folder,"filler"),Buffer.alloc(4e6,1));
  }
  writeFileSync(join(cwd,"room.local.ts"),`
    import {Local,Room} from "./policy.ts";
    export default Room.run("Mac",function*(){
      const mac=yield* Local.Disk("Home",{keepFree:"100 GB"});
      for(const folder of ["Movies","Desktop"]) yield* mac.budget(folder,{path:"~/"+folder,limit:"1 MB",
        onOver:{kind:"archive",mode:folder==="Desktop" ? "automatic" : "review",after:"30d",
        minimum:"1 MB",files:["*.mov"],skip:f=>f.name==="keep.mov"}});
    });
  `);
  execFileSync(process.execPath,["--input-type=module","-e",`
    import assert from "node:assert/strict";
    import {readFileSync,existsSync} from "node:fs";
    import {run,preview,restore} from "./engine.ts";
    import {free,file,hash} from "./storage.ts";
    const target=free()+1e9;
    assert.equal(preview().count,0);
    assert.equal(run("monitor",target,{automatic:true}).completed,0);
    assert.equal(run("daily",target,{automatic:true}).completed,0);
    assert.equal(run("target",1,{automatic:true}).completed,0);
    assert.equal(existsSync("requests"),false);
    const result=run("target",target,{automatic:true});
    assert.equal(result.count,2);
    assert.equal(result.completed,1);
    assert.match(restore("last"),/Desktop/);
    assert(existsSync(file("pins/"+hash("Desktop/first.mov"))));
    assert(!existsSync(file("pins/"+hash("first.mov"))));
    assert.equal(readFileSync("requests","utf8"),"inventory:Desktop\\nmove:Desktop\\nrestore:Desktop\\n");
    const {appendFileSync,writeFileSync}=await import("node:fs");
    appendFileSync(file("events.jsonl"),JSON.stringify({id:"12345678-abcd",event:"released",folder:"ZIPs",name:"test.zip",bytes:123})+"\\n");
    assert.match(restore("12345678-abcd"),/Downloads/);
    assert(existsSync(file("pins/"+hash("test.zip"))));
    assert(readFileSync("requests","utf8").endsWith("restore:ZIPs\\n"));
    const {toggle,rules}=await import("./jobs.ts");
    writeFileSync("management.local.json",JSON.stringify({temp:{mode:"review",hours:72}}));
    const old=hash(JSON.stringify(rules().temp));
    toggle("temp",old);
    assert.equal(rules().temp.mode,"automatic");
    assert.throws(()=>toggle("temp",old),/Rule changed/);
  `],{cwd,env:{...process.env,HOME:home}});
});

test("free-space math includes leases, reports the residual gap and distinguishes unknown from zero", () => {
  const roomLeft = headroom(20,100,5,30);
  assert.equal(roomLeft.gap,85);
  assert.equal(roomLeft.projectedFree,50);
  assert.equal(roomLeft.stillNeeded,55);
  assert.equal(headroom(92,100,0,10).stillNeeded,0);
  assert.equal(headroom(110,100,0).surplus,10);
  assert.equal(headroom(90,100,0).stillNeeded,null);
  assert.equal(headroom(90,100,0,0).stillNeeded,10);
});

test("quota is charged for whole uploads; later small files fit and shared blocks do not inflate progress", () => {
  const queue = [
    { bytes: 120, allocated: 120 },
    { bytes: 60, allocated: 20 },
    { bytes: 45, allocated: 45 },
    { bytes: 40, allocated: 48 },
  ];
  const fit = fitQuota(queue,100);
  assert.deepEqual(fit,{ recoverable:60, skipped:2 });
  assert.deepEqual(capacity(90,225,100,fit.recoverable),{
    maximum:60, residual:30, bound:"iCloud capacity",
  });
  assert.equal(fitQuota(queue,39).recoverable,0);
  assert.equal(capacity(100,20,300).residual,80);
  assert.equal(capacity(10,20,300).maximum,10);
  assert.equal(capacity(100,20,null).maximum,null);
  assert.equal(capacity(100,null,300).residual,null);
  assert.equal(capacity(0,null,null).residual,0);
});

test("the dashboard distinguishes a running uploader from a stopped or paused monitor", () => {
  const s: State = {
    active:true, mode:"target", pausedUntil:null, nextBatch:null, free:40, target:100, reserved:0,
    ...headroom(40,100,0,25), budgets:[],
    latest:{ at:new Date().toISOString(),outcome:"working",note:"",free:40,gap:60,target:100,
      before:10,completed:1,transferred:30,released:30,reserved:0 },
  };
  assert.equal(activity(s),"Archiving");
  assert.equal(activity({...s,active:false}),"Stopped");
  assert.equal(activity({...s,pausedUntil:Date.now()+10000}),"Paused");
  assert.equal(activity({...s,mode:"monitor"}),"Monitor");
  assert.equal(activity({...s,gap:0,free:100}),"Target met");
  assert.equal(activity({...s,latest:{...s.latest!,outcome:"blocked"}}),"Blocked");
});

test("the overview distinguishes a shortfall, a reachable target and an unknown quota; motion follows the file", () => {
  const s: State = {
    active:true, mode:"target", pausedUntil:null, nextBatch:null, free:72e9, target:100e9, reserved:0,
    ...headroom(72e9,100e9,0,8e9), budgets:[],
    latest:{ at:new Date().toISOString(),outcome:"working",note:"",free:72e9,gap:28e9,target:100e9,
      before:70e9,completed:2,count:4,transferred:2e9,released:2e9,reserved:0,current:"private.mov",potential:8e9 },
  };
  const view = {...liveOverview(s),checking:false,...capacity(s.gap,8e9,60e9)};
  const text = (data:ReturnType<typeof liveOverview>,frame:number) =>
    overview(data,72,{frame}).map(r=>r.map(([t])=>t).join("")).join("\n");
  const initial=text(view,0);
  assert.match(initial,/20 GB still needed/);
  assert.match(initial,/80 GB free/);
  assert.match(initial,/2 of 4 videos moved/);
  assert.doesNotMatch(initial,/private.mov/);
  assert.ok(proposalNeeded(view));
  assert.equal(proposalNeeded({...view,...capacity(s.gap,35e9,60e9)}),false);
  const prompt=spacePrompt(view);
  assert.match(prompt,/100 GB free/);
  assert.match(prompt,/20 GB more/);
  assert.doesNotMatch(prompt,/private\.mov|88 GB more/);
  assert.match(initial,/● Active +Downloads .*→ +iCloud Drive\/Room\/Downloads/);
  assert.notEqual(text(view,6),initial);
  assert.match(text({...view,...capacity(s.gap,35e9,60e9)},1),/Goal within reach/);
  assert.match(text({...view,activity:"Waiting",progress:null,...capacity(s.gap,35e9,null)},1),/iCloud quota unknown/);
  for (const idle of [liveOverview({...s,pausedUntil:Date.now()+10000}),liveOverview({...s,latest:{...s.latest!,current:undefined}})])
    assert.equal(text(idle,0),text(idle,6));
});

function goalView(free:number, possible:number|null, reserved=0, target=100e9) {
  const gap=Math.max(0,target+reserved-free);
  return {
    free, target, reserved, gap, ...capacity(gap,possible,1000e9),
    activity:"Archiving", mode:"target", budgets:[],
    progress:{ completed:10,total:30,transferred:7e9,inFlight:true },
  } satisfies ReturnType<typeof liveOverview>;
}

const plain = (rows:Row[]) => rows.map(r=>r.map(([s])=>s).join("")).join("\n");

test("timeline separates measured change from completed work and preserves both sides of a restore",()=>{
  const now=Date.UTC(2026,11,17,14), at=now-20*60_000;
  const receipt=JSON.stringify({kind:"temp",items:2,private:1e9,free:78e9,at});
  const event=(event:string,t=at)=>JSON.stringify({id:"move",at:new Date(t).toISOString(),event,
    folder:"ZIPs",name:"sensitive.zip",bytes:4e9});
  const ledger=collect(["{",JSON.stringify({at:now-31*day,free:8e9}),receipt,receipt,
    JSON.stringify({at:now+1,free:0}),JSON.stringify({at:now-2*hour,free:68e9}),
    JSON.stringify({at:at-1,kind:"browser",applied:false,items:1,private:12e9})],
    ["started","verified","moved","stored","released","released"].map(e=>event(e))
      .concat(["{",event("restored",now-60_000)]),now);
  assert.equal(ledger.actions.length,3);
  assert.doesNotMatch(JSON.stringify(ledger),/sensitive/);
  const live={at:now,free:70e9};
  const h=period(ledger,live,"h");
  assert.equal(h.change,-8e9);
  assert.equal(period(ledger,live,"d").change,2e9);
  assert.equal(h.slots.length,2);
  const selected=period(ledger,live,"h",h.slots[0]);
  assert.deepEqual(selected.groups.map(g=>g.type),["archive","clean"]);
  assert.equal(selected.nearest?.free,78e9);
  assert.equal(period(ledger,live,"h",h.slots[1]).groups[0].type,"restore");
});

test("a timeline leaves missing readings blank and keeps the cursor on the action at every width",()=>{
  const now=Date.UTC(2026,11,17,14),live={at:now,free:71e9};
  const ledger:Ledger={points:[{at:now-hour,free:36e9}],actions:[
    {type:"clean",source:"Test browser caches",at:now-hour/2,count:151,bytes:20e9}]};
  assert.equal(period({points:[],actions:[]},live,"h").change,null);
  for(const width of [48,72,116]) {
    const all=timelineRows(ledger,live,100e9,"h",width,36);
    assert.ok(all.every(r=>cells(r)<=width));
    assert.match(plain(all),/Gaps = no readings/);
    const dots=plain(all).match(/[\u2801-\u28ff]/gu);
    assert.equal(dots?.length,2);
    const focused=timelineRows(ledger,live,100e9,"h",width,36,now-hour/2);
    assert.ok(focused.every(r=>cells(r)<=width));
    assert.match(plain(focused),/No reading within 5 min/);
    assert.equal(plain(all).split("\n").find(r=>r.startsWith("Actions "))!.indexOf("█"),
      plain(focused).split("\n").find(r=>r.startsWith("Actions "))!.indexOf("▲"));
  }
});

test("the manager separates queue estimates, app blockers and automatic overages on one screen",()=>{
  const view={...goalView(80e9,12e9),multiple:true,queues:{ZIPs:{count:4,potential:12e9}},
    unavailable:["Cap"],current:"bundle.zip",transfer:{folder:"ZIPs" as const,id:"move",bytes:1e9},
    budgets:[{name:"VM",used:13e9,limit:10e9,response:{label:"Inspect",detail:"Use the app"}},
      {name:"Scratch",used:10e9,limit:5e9,response:{label:"72h cleanup",detail:"Disposable only",batch:"temp"}}]};
  const manager={rules:{temp:{mode:"automatic" as const,hours:72}},results:{cap:{at:1,error:"Close Cap first"}}};
  for(const width of [48,72,104]){
    const {rows,dock}=overviewPanels(view,width,{height:32,interactive:true,manager,frame:5});
    assert.ok([...rows,...dock].every(row=>cells(row)<=width));
    assert.match(plain(rows),/80 GB free[\s\S]*Manage automatic rules[\s\S]*Downloads ZIPs[\s\S]*Close Cap first/);
    assert.match(plain(rows),/Automatic · over budget[\s\S]*Scratch[\s\S]*App or manual review[\s\S]*VM/);
    assert.match(plain(dock),/Downloads.*→.*Room\/ZIPs[\s\S]*bundle.zip/);
  }
});

function gridCounts(rows: Row[]) {
  const grid = rows.filter(row=>row[0]?.[0]==="│ ").map(row=>plain([row]).split("│")[1]).join("");
  assert.equal(grid.replaceAll(" ","").length,100);
  return ["□","↑","■"].map(c=>grid.split(c).length-1);
}

test("the grid separates measured free space from potential and verified bytes", () => {
  const current=goalView(11.02e9,3.79e9);
  const moved={...current,progress:{...current.progress,completed:15,transferred:8e9}};
  for (const width of [48,72,80,116]) {
    const rows=overview(current,width,{interactive:true,height:24});
    assert.ok(rows.every(row=>cells(row)<=width));
    assert.match(plain(rows),/11.02 GB free[\s\S]*100 GB target[\s\S]*88.98 GB to go/);
    assert.doesNotMatch(plain(rows),/slot/i);
    assert.deepEqual(gridCounts(rows),[11,3,86]);
    assert.deepEqual(gridCounts(overview(moved,width)),gridCounts(rows));
    assert.deepEqual(gridCounts(overview(goalView(11.02e9,null),width)),[11,0,89]);
  }
  assert.deepEqual(gridCounts(overview(goalView(99.99e9,1e9),72)),[99,1,0]);
  assert.deepEqual(gridCounts(overview(goalView(105e9,10e9),72)),[100,0,0]);
  assert.deepEqual(gridCounts(overview(goalView(40e9,20e9,5e9,75e9),72)),[50,25,25]);
});

test("live detail follows the current move ID and never leaks into snapshots", () => {
  const current={...goalView(17e9,4e9),current:"Demo\x1b.mov",transfer:{id:"new",bytes:82e6},netChange:34e6};
  const events=[{id:"old",event:"released",bytes:42,at:""},{id:"new",event:"moved",bytes:82e6,at:""}];
  const stage=transferStage(current.transfer.id,events);
  assert.equal(stage,"Freeing space");
  assert.equal(transferStage("next",events),"Preparing");
  const screen=plain(overview(current,72,{interactive:true,stage,frame:2}));
  assert.match(screen,/Freeing space +Demo\?\.mov +82 MB/);
  assert.match(screen,/Free space this run +\+34 MB/);
  assert.doesNotMatch(plain(overview(current,72)),/Demo/);
  assert.doesNotMatch(plain(overview({...current,progress:null},72,{interactive:true})),/Demo/);
});

test("only the active transfer animates", () => {
  const current=goalView(11e9,4e9);
  const render=(data:ReturnType<typeof liveOverview>,frame?:number)=>overview(data,80,{interactive:true,frame});
  const first=render(current,2), later=render(current,12);
  assert.notDeepEqual(first.slice(0,7),later.slice(0,7));
  assert.deepEqual(gridCounts(first),gridCounts(later));
  assert.notEqual(plain(first),plain(later));
  for (const activity of ["Paused","Stopped","Blocked","Waiting","Monitor"] as const) {
    const inactive={...current,activity};
    assert.deepEqual(render(inactive,2),render(inactive,12));
  }
  const between={...current,progress:{...current.progress,inFlight:false}};
  assert.deepEqual(render(between,2),render(between,12));
});

test("the transfer dock stays separate from long budgets and shows the real route and stage", () => {
  const current={...goalView(17e9,4e9),current:"Recording.mov",transfer:{id:"now",bytes:82e6},netChange:34e6,
    budgets:Array.from({length:11},(_,i)=>({name:`Folder ${i}`,used:1e9,limit:2e9})),
    route:{from:"~/Downloads",to:"iCloud Drive/Room/Downloads",age:"30d",files:["*.mov"]} as const};
  for (const width of [48,60,72,80,116]) {
    const opts={interactive:true,height:27,frame:5,stage:"Uploading",last:{name:"Previous.mov",at:new Date().toISOString(),bytes:3e6}};
    const {rows,dock}=overviewPanels(current,width,opts);
    assert.ok([...rows,...dock].every(row=>cells(row)<=width));
    assert.match(plain(rows),/Folder 10/);
    assert.doesNotMatch(plain(rows),/Recording.mov/);
    assert.match(plain(dock),/● Active[\s\S]*Downloads .*→ +iCloud Drive\/Room\/Downloads/);
    const other=overviewPanels({...current,transfer:{...current.transfer,folder:"Desktop"}},width,opts);
    assert.match(plain(other.dock),/Desktop .*→ +iCloud Drive\/Room\/Desktop/);
    assert.match(plain(dock),/Uploading +Recording.mov +82 MB/);
    assert.match(plain(dock),/10 of 30 videos moved/);
    assert.doesNotMatch(plain(dock),/Previous/);
    const idle=overviewPanels({...current,activity:"Idle",progress:null,maximum:0},width,opts).dock;
    assert.match(plain(idle),/No eligible videos[\s\S]*Last moved/);
    assert.doesNotMatch(plain(idle),/● Active|Recording\.mov|Uploading|◆/);
  }
});

test("the last transfer does not bring back candidates from an earlier audit", () => {
  const s: State = {
    active:true,mode:"target",pausedUntil:null,nextBatch:null,free:15e9,target:100e9,reserved:0,
    ...headroom(15e9,100e9,0,0),budgets:[],
    latest:{at:new Date(2000).toISOString(),outcome:"blocked",note:"",free:15e9,gap:85e9,target:100e9,
      before:11e9,completed:4,count:4,transferred:4e9,released:4e9,reserved:0,potential:0},
  };
  const scan={at:1000,eligible:4e9,cloud:50e9,budgets:[],fit:null,
    route:{from:"~/Downloads",to:"iCloud Drive/Room/Downloads",age:"30d",files:["*.mov"]} as const};
  assert.equal(liveOverview(s,scan).maximum,0);
  assert.equal(liveOverview(s,{...scan,at:3000,eligible:2e9}).maximum,2e9);
  const empty = {...s,latest:{...s.latest!,note:"No eligible Downloads videos.",count:0}};
  const initial = plain(overview(liveOverview(empty),72));
  assert.match(initial,/Checking Downloads/);
  assert.doesNotMatch(initial,/Blocked|No eligible|Needs attention/);
  const finished = plain(overview(liveOverview(empty,{...scan,at:3000,eligible:0,conflicts:1,budgets:undefined}),72));
  assert.match(finished,/No eligible videos/);
  assert.match(finished,/1 name conflict skipped/);
  assert.match(finished,/50 GB free in iCloud/);
  assert.doesNotMatch(finished,/Blocked|Checking Downloads/);
  assert.equal(activity({...empty,latest:{...empty.latest,note:"Upload timed out"}},0),"Blocked");
});

test("idle auto-archive explains why the queue is empty without counting a conflict twice", () => {
  const idle = { ...goalView(17e9,0), activity:"Idle", progress:null, count:0, conflicts:1,
    review:1, reviewConflicts:1, breakdown:{ recent:15, offline:5, protectedCount:0, uncredited:0, nextAgeAt:Date.now()+86400000 } } as const;
  for (const width of [48,72,116]) {
    const rows=overview(idle,width,{interactive:true,recovery:true});
    assert.ok(rows.every(row=>cells(row)<=width));
    const text=plain(rows);
    assert.match(text,/0 files moving · Queue empty/);
    assert.match(text,/Recovery plan · not queued/);
    assert.match(text,/21 checked · 15 too recent · 5 not local/);
    assert.match(text,/Next video reaches/);
    assert.match(text,/1 name conflict skipped · review in 3 Activity/);
    assert.match(text,/Auto-archive on/);
    assert.doesNotMatch(text,/transfer to review|Freeing up space|Blocked/);
  }
  assert.doesNotMatch(plain(overview({...idle,activity:"Stopped"},72)),/Auto-archive on/);
});

test("explicit folder paths drive live measurements regardless of the budget name", t => {
  const root = mkdtempSync(join(tmpdir(),"room-explicit-"));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  mkdirSync(join(root,"demo.cap"));
  mkdirSync(join(root,"other"));
  const config = room({ keepFree:"75 GB", monitor:{ Exports:{ path:join(root,"*.cap"),limit:"5 GB" } } });
  const [disk, folder] = plan(config.stack).rows;
  assert.equal(disk.target,75e9);
  assert.equal(folder.limit,5e9);
  assert.deepEqual(folder.items?.map(f => f.path),[realpathSync(join(root,"demo.cap"))]);
  assert.equal(config.downloads,undefined);
});

test("monitoring cannot move files; automatic mode requires pressure and a full day between batches", () => {
  const now = Date.now();
  assert.equal(decide("monitor", 100, 0, 0, now), "permission_needed");
  assert.equal(decide("target", 0, 0, 0, now), "ready");
  assert.equal(decide("target", 100, now + 1, 0, now), "paused");
  assert.equal(decide("daily", 100, 0, now + 1, now), "daily_limit");
  assert.equal(decide("daily", 100, 0, now, now), "work");
  assert.equal(decide("target", 100, 0, now + 1, now), "work");
});

test("target mode crosses batch boundaries; conflicts and stale plan IDs are never accepted", () => {
  const clips: Item[] = Array.from({length: 6}, (_, i) => ({
    name: `${i}.mov`, identity: String(i), lastUsed: 6-i, conflict: i === 4,
    bytes: 300_000_000, allocated: 300_000_000,
  }));
  const all = select(clips,false);
  const shared = select([{...clips[0],allocated:0},{...clips[4],allocated:0}],false);
  assert.equal(shared.count,0);
  assert.equal(shared.conflicts,1);
  assert.equal(all.potential,1_500_000_000);
  assert.deepEqual(all.items.map(x => x.name), ["5.mov","3.mov","2.mov","1.mov","0.mov"]);
  const limited = select(clips,true);
  assert.equal(limited.bytes,900_000_000);
  clips[5].identity = "modified";
  assert.notEqual(limited.id,select(clips,true).id);
  assert.equal(select([{...clips[0], bytes: 1e9+1}],true).count,0);
});

test("legacy history does not offer unfinished transfers for restore", () => {
  const line = JSON.stringify({ id: "batch", output: "Waiting for iCloud: 100 bytes" });
  assert.deepEqual(legacy(line),[]);
  assert.equal(legacy(JSON.stringify({ id: "batch", verifiedBytes: { "old.mov": 100 } }))[0].bytes,100);
});

test("two jobs cannot claim the same space and a failed job releases its lease", t => {
  const root = mkdtempSync(join(tmpdir(),"room-lease-"));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  execFileSync(process.execPath, ["--input-type=module","-e",`
    import assert from 'node:assert/strict';
    import { reserve, reserved, free, lock } from './storage.ts';
    const amount = Math.floor(free()*0.6/1e6);
    assert.ok(amount > 0);
    await assert.rejects(reserve(amount+' MB', async () => {
      assert.equal(reserved(),amount*1e6);
      await assert.rejects(reserve(amount+' MB', () => {}), /Insufficient/);
      throw new Error("job cancelled");
    }), /job cancelled/);
    assert.equal(reserved(),0);
    lock('worker', () => assert.throws(() => lock('worker',()=>{}),/busy/));
  `], { env: {...process.env,HOME:root} });
});

test("only unpinned videos older than 30 days qualify at or above 80%", () => {
  const files = [
    { name: "old.mov", ageDays: 31, pinned: false },
    { name: "boundary.mov", ageDays: 30, pinned: false },
    { name: "pinned.mov", ageDays: 60, pinned: true },
  ];
  assert.ok(simple.preview("50 GB", files).rows.every(row => row.action === "Keep"));
  assert.ok(policy.preview("39.999 GB", files).rows.every(row => row.action === "Keep"));
  for (const used of ["40 GB", "45 GB"] as const) {
    const preview = policy.preview(used, files);
    assert.equal(preview.destination, "/Volumes/Studio/Video");
    assert.deepEqual(preview.rows.filter(row => row.action === "Move").map(row => row.name), ["old.mov"]);
  }
});

test("a custom archive can select whole folders and use a different destination", () => {
  const build = (at: `${number}%`) => room({
    Chrome: "10 GB", Agents: "150 GB",
    Video: {
      limit: "50 GB",
      archive: {
        at, olderThan: "12h", to: "/Volumes/Vault",
        skip: item => item.kind !== "folder" || item.pinned,
      },
    },
  });
  assert.throws(() => build("101%"), /archive.at/);
  assert.throws(() => build("0%"), /archive.at/);
  const preview = build("60%").preview("30 GB", [
    { name: "Day 1", kind: "folder", ageDays: 1, pinned: false },
    { name: "Day 2", kind: "folder", ageDays: 0.5, pinned: false },
    { name: "Day 3", kind: "folder", ageDays: 1, pinned: true },
    { name: "edit.mov", kind: "file", ageDays: 1, pinned: false },
  ]);
  assert.equal(preview.destination, "/Volumes/Vault");
  assert.deepEqual(preview.rows.map(row => row.action), ["Move", "Keep", "Keep", "Keep"]);
});

test("a mounted destination can replace iCloud without changing the source or touching files", t => {
  const root = mkdtempSync(join(tmpdir(), "room-preview-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const movie = join(root, "film.MOV");
  writeFileSync(movie, "example");
  writeFileSync(join(root, "notes.txt"), "not a movie");
  symlinkSync(movie, join(root, "alias.mov"));
  const stack = (cloud: boolean) => Room.Stack("Demo", function* () {
    const disk = yield* Local.Disk("Home", { path: root, keepFree: "1 GB" });
    const vault = cloud ? yield* Apple.iCloud("Cloud", { folder: "Room" })
      : yield* Local.Folder("USB", { path: join(root, "archive") });
    yield* disk.archive("Clips", { from: Local.files([root], ["*.mov"]), after: "30d", to: vault });
  });
  assert.equal(plan(stack(true)).rows[2].items?.length, 0);
  const later = Date.now() + 31 * 86_400_000;
  const [cloud, usb] = [true, false].map(v => plan(stack(v), later).rows[2]);
  assert.deepEqual(cloud.items?.map(f => f.path), [realpathSync(movie)]);
  assert.deepEqual(cloud.items, usb.items);
  assert.equal(cloud.to, "Cloud");
  assert.equal(usb.to, "USB");
  assert.equal(readFileSync(movie, "utf8"), "example");
});

test("a budget measures only its own folders and duplicate allocations fail closed", t => {
  const root = mkdtempSync(join(tmpdir(), "room-budget-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "run-1"));
  writeFileSync(join(root, "run-1", "output"), "test");
  symlinkSync(root, join(root, "run-2"));
  function config(overlap: boolean) {
    return Room.Stack("Demo", function* () {
      const disk = yield* Local.Disk("Home", { path: root, keepFree: "1 GB" });
      const from = Local.folders(root, "run-*");
      yield* disk.budget("Builds", { from, limit: "1 MB" });
      if (overlap) yield* disk.budget("Scratch", { from, limit: "1 GB" });
    });
  }
  assert.equal(plan(config(false)).rows[1].items?.length, 1);
  assert.throws(()=>plan(config(false),Date.now(),performance.now()-1),/Budget scan timed out/);
  assert.throws(() => plan(config(true)), /Overlapping/);
  assert.throws(() => Local.folders(root, "../*"), /bounded/);
});

import { week, live as studioLive } from "./studio.ts";

test("Studio keeps absent readings blank and never credits a receipt to disk free",()=>{
  const now=10*day;
  const points=week({points:[{at:now-4*hour,free:8e9}],actions:[
    {at:now-2*hour,type:"archive",bytes:5e9,source:"Movies",count:1},
    {at:now-2*hour,type:"restore",bytes:2e9,source:"Downloads",count:1},
  ]},now,7e9);
  assert.deepEqual(points.filter(p=>p.known).map(p=>p.value),[8000,7000]);
  const receipt=points.find(p=>p.event)!;
  assert.equal(receipt.known,false);
  assert.match(receipt.event,/archived 5.00 GB.*restored 2.00 GB/);
});

test("Studio suppresses stale transfer identity and distinguishes forecasts from the goal",()=>{
  const data=studioLive({active:true,mode:"target",free:80e9,target:100e9,reserved:2e9,gap:22e9,
    budgets:[],recoverable:3e9,latest:{outcome:"blocked",note:"Interrupted",current:"old.mov",
      transfer:{id:"old",bytes:3e9},completed:0}} as State,{points:[],actions:[]});
  assert.equal(data.goal,102000);
  assert.equal(data.free,80000);
  assert.equal(data.filename,"");
  assert.equal(data.route,"");
  assert.match(data.proof,/estimate: up to 3.00 GB/);
  assert.ok(data.folders.every(f=>!f.known));
});
