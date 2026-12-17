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
import { decide, legacy, select, type Item } from "./engine.ts";
import { capacity, fitQuota } from "./quota.ts";
import { activity, type State } from "./audit.ts";
import { cells, liveOverview, overview, proposalNeeded, type Row } from "./overview.ts";
import { spacePrompt } from "./prompt.ts";
import { execFileSync, spawnSync } from "node:child_process";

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
  assert.match(initial,/20 GB +Still needed/);
  assert.match(initial,/80 GB free/);
  assert.match(initial,/2 of 4 videos moved/);
  assert.doesNotMatch(initial,/private.mov/);
  assert.ok(proposalNeeded(view));
  assert.equal(proposalNeeded({...view,...capacity(s.gap,35e9,60e9)}),false);
  const prompt=spacePrompt(view);
  assert.match(prompt,/100 GB free/);
  assert.match(prompt,/20 GB more/);
  assert.doesNotMatch(prompt,/private\.mov|88 GB more/);
  assert.ok(text(view,6).indexOf("━")>initial.indexOf("━"));
  assert.match(text({...view,...capacity(s.gap,35e9,60e9)},1),/Goal within reach/);
  assert.match(text({...view,...capacity(s.gap,35e9,null)},1),/Quota unknown/);
  for (const idle of [liveOverview({...s,pausedUntil:Date.now()+10000}),liveOverview({...s,latest:{...s.latest!,current:undefined}})])
    assert.equal(text(idle,0),text(idle,6));
});

function lockerView(free:number, possible:number|null, reserved=0, target=100e9) {
  const gap=Math.max(0,target+reserved-free);
  return {
    free, target, reserved, gap, ...capacity(gap,possible,1000e9),
    activity:"Archiving", mode:"target", budgets:[],
    progress:{ completed:10,total:30,transferred:7e9,inFlight:true },
  } satisfies ReturnType<typeof liveOverview>;
}

function slots(rows:Row[]) {
  const grid=rows.filter(r=>r[0]?.[0]==="│ ").map(r=>r.map(([s])=>s).join("").split("│")[1]).join("");
  assert.equal(grid.replaceAll(" ","").length,100);
  return ["□","↑","■"].map(c=>grid.split(c).length-1);
}

test("the locker opens with measured free space, not transferred bytes or the forecast", () => {
  const current=lockerView(11.02e9,3.79e9);
  const moved={...current,progress:{...current.progress,completed:15,transferred:8e9}};
  for (const width of [48,72,80,116]) {
    const rows=overview(current,width,{interactive:true,height:24});
    assert.ok(rows.every(row=>cells(row)<=width));
    assert.deepEqual(slots(rows),[11,4,85]);
    assert.deepEqual(slots(overview(moved,width)),[11,4,85]);
    assert.deepEqual(slots(overview(lockerView(12.02e9,2.79e9),width)),[12,3,85]);
  }
  assert.deepEqual(slots(overview(lockerView(12e9,null),72)),[12,0,88]);
  assert.deepEqual(slots(overview(lockerView(97e9,0),72)),[97,0,3]);
  assert.deepEqual(slots(overview(lockerView(99.99e9,0),72)),[99,0,1]);
  assert.deepEqual(slots(overview(lockerView(99.99e9,1e9),72)),[99,1,0]);
  assert.deepEqual(slots(overview(lockerView(105e9,10e9),72)),[100,0,0]);
  assert.deepEqual(slots(overview(lockerView(40e9,20e9,5e9,75e9),72)),[50,25,25]);
  assert.deepEqual(slots(overview({...current,...capacity(current.gap,3.79e9,2e9,1e9)},72)),[11,1,88]);
});

test("the wave moves across eligible slots only while a file is in flight", () => {
  const current=lockerView(11e9,4e9);
  const render=(data:ReturnType<typeof liveOverview>,frame?:number)=>overview(data,80,{interactive:true,frame});
  const arrows=(rows:Row[])=>rows.flat().filter(([s])=>s.trim()==="↑").slice(0,4).map(([,color])=>color);
  const first=arrows(render(current,2));
  const last=arrows(render(current,12));
  assert.notEqual(first[0],first[3]);
  assert.equal(first[0],last[3]);
  assert.deepEqual(slots(render(current)),slots(render(current,12)));
  for (const activity of ["Paused","Stopped","Blocked","Waiting","Monitor"] as const) {
    const inactive={...current,activity};
    assert.deepEqual(render(inactive,2),render(inactive,12));
  }
  const between={...current,progress:{...current.progress,inFlight:false}};
  assert.deepEqual(render(between,2),render(between,12));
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
  assert.deepEqual(slots(overview(liveOverview(s,scan),72)),[15,0,85]);
  assert.deepEqual(slots(overview(liveOverview(s,{...scan,at:3000,eligible:2e9}),72)),[15,2,83]);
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
  assert.throws(() => plan(config(true)), /Overlapping/);
  assert.throws(() => Local.folders(root, "../*"), /bounded/);
});
