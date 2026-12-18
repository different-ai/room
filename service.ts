import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import policy from "./config.ts";
import { plan } from "./plan.ts";
import { recordGrowth } from "./growth.ts";
import { location, responseText } from "./actions.ts";
import { rules } from "./jobs.ts";
import { type Mode, type Snapshot, automaticRoutes, nextBatch, paused, run, snapshot } from "./engine.ts";
import { file, free, gb, init, read, reserved, save } from "./storage.ts";

const home = homedir();
const label = "local.room.monitor";
const domain = `gui/${process.getuid?.()}`;
const plist = join(home, "Library/LaunchAgents", label + ".plist");
const budgets = file("budgets.json");
const loaded = () => spawnSync("/bin/launchctl", ["print", `${domain}/${label}`], { stdio: "ignore" }).status === 0;
const xml = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
export const describe = (mode: Mode) => ({ monitor: "Monitor only", daily: "Automatic · up to 1 GB per 24 hours",
  target: "Automatic · until target or out of eligible files" })[mode];
export function mode(active = loaded()): Mode {
  if (!existsSync(plist) || !active) return "monitor";
  const text = read(plist);
  if (text.includes("<string>--until-target</string>")) return "target";
  return text.includes("<string>--auto</string>") ? "daily" : "monitor";
}

function budget(name: string, deadline?:number) {
  if (deadline!==undefined && performance.now()>=deadline) return {name,error:"scan timed out"};
  try {
    const rule = policy.stack.resources.find(r => r.kind === "budget" && r.name === name);
    if (rule?.kind === "budget") {
      const row = plan({ ...policy.stack, resources:[rule] },Date.now(),deadline).rows[0];
      if (row.kind === "budget") return { name, used: row.used, limit: row.limit, over: row.over,
        matched: row.items.length, source: JSON.stringify(rule.from), measuredAt: Date.now() };
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code==="ETIMEDOUT" || String(error).includes("Budget scan timed out"))
      return {name,error:"scan timed out"};
    if (String(error).includes("Operation not permitted")) return { name, error: "access denied" };
  }
  return { name, error: "scan unavailable" };
}
export function check(setting: Mode, afterRun?:()=>void) {
  init();
  run(setting, policy.keepFree, { automatic: true });
  afterRun?.();
  const prior:ReturnType<typeof budget>[]=existsSync(budgets) ? JSON.parse(read(budgets)) : [];
  const deadline=performance.now()+120_000;
  const rows = policy.stack.resources.filter(r => r.kind === "budget").map(r => {
    const result=budget(r.name,Math.min(deadline,performance.now()+45_000));
    if (result.error!=="scan timed out") return result;
    const last=prior.find(b=>b.name===r.name && b.source===JSON.stringify(r.from) && b.measuredAt);
    return last ? {...last,error:result.error} : result;
  });
  save(budgets, JSON.stringify(rows));
  recordGrowth([...prior,...rows]);
}
export function headroom(available: number, target: number, held: number, possible?: number) {
  const gap = Math.max(0, target + held - available);
  const surplus = Math.max(0, available - held - target);
  const recovery = possible === undefined ? null : Math.max(0, possible);
  return { gap, surplus, recoverable: recovery,
    projectedFree: recovery === null ? null : available + recovery,
    stillNeeded: recovery === null ? null : Math.max(0, gap - recovery) };
}
function summary(available: number, target: number, held: number, possible?: number) {
  const { gap, surplus, recoverable, projectedFree, stillNeeded } = headroom(available,target,held,possible);
  const fmt = (n: number) => gb(n).replace(".00 GB"," GB");
  const lines = [`${fmt(available)} free now · keep ${fmt(target)} free${held ? ` · ${fmt(held)} reserved by jobs` : ""}`];
  if (!gap) lines.push(surplus ? `Target met · ${fmt(surplus)} above target` : "Target met");
  else {
    lines.push(`${fmt(gap)} short of target`);
    if (recoverable !== null && projectedFree !== null && stillNeeded !== null) {
      if (recoverable === 0) lines.push("No eligible files in the last check.");
      else if (stillNeeded > 0) {
        lines.push(`Archive could free up to ${fmt(recoverable)} → ${fmt(projectedFree)} free`);
        lines.push(`${fmt(stillNeeded)} still needed elsewhere at current usage`);
      } else lines.push(`Archive: up to ${fmt(recoverable)} eligible · stop at target`);
    }
  }
  return lines;
}
export function render(s: Snapshot, includeSummary = true) {
  const lines = includeSummary && s.target ? summary(s.free,s.target,s.reserved,s.potential) : [];
  if (s.count !== undefined && (s.completed || s.current)) lines.push(`${s.completed}/${s.count} files verified and off disk`);
  if (s.conflicts) lines.push(`${s.conflicts} name conflicts skipped`);
  lines.push(`${s.note}${s.current ? ` · ${JSON.stringify(s.current)}` : ""}`);
  if (s.completed) {
    const delta = s.free - s.before;
    lines.push(`${gb(s.transferred)} transferred · ${gb(s.released)} local allocation released · net free ${delta >= 0 ? "+" : "−"}${gb(Math.abs(delta))} during run`);
  }
  return lines.join("\n");
}
export function inspect(brief: boolean) {
  const active = loaded(), setting = mode(active), latest = snapshot(), until = paused();
  const available = free(), held = reserved();
  const rows: ReturnType<typeof budget>[] = existsSync(budgets) ? JSON.parse(read(budgets)) : [];
  const next = setting === "daily" ? nextBatch() : 0;
  if (!brief) for (const row of rows) {
    if (!row.error || row.error==="scan timed out") continue;
    const live = budget(row.name);
    if (!live.error) Object.assign(row,live,{ error: undefined, foreground: true });
  }
  const possible = policy.downloads || (setting==="target" && (automaticRoutes().length || latest?.multiple)) ? latest?.potential : undefined;
  const space = headroom(available,policy.keepFree,held,possible);
  return { active, mode: setting, pausedUntil: until || null, nextBatch: next || null,
    free: available, target: policy.keepFree, reserved: held, ...space, latest, budgets: rows.map(row=>{
      const budget=policy.stack.resources.find(r=>r.kind==="budget" && r.name===row.name);
      return {...row,response:budget?.kind==="budget" ? responseText(budget.onOver,budget.from.pattern,setting==="target") : undefined};
    }) };
}
export function status(json: boolean, brief: boolean) {
  const data = inspect(brief);
  if (json) return JSON.stringify(data, null, 2);
  const { active, mode: setting, latest, pausedUntil: until, free: available, reserved: held, budgets: rows } = data;
  const space = data, possible = data.recoverable ?? undefined;
  const label = active ? describe(setting) : "Stopped";
  const lines = summary(available,policy.keepFree,held,possible);
  const moving=latest?.outcome==="working" && latest.current && latest.transfer;
  const route=moving ? location(moving.folder) : policy.downloads ?? automaticRoutes()[0];
  if (moving || route) {
    const from=route?.from ?? "~/Downloads", to=route?.to ?? "iCloud Drive/Room/Downloads";
    const state=moving ? "● Active" : !active ? "○ Stopped" : until ? "○ Paused" :
      setting==="monitor" ? "○ Monitor" : latest?.outcome==="working" ? "○ Rechecking" :
      latest?.outcome==="blocked" ? "○ Needs attention" : possible && space.gap ? "○ Waiting" : "○ Idle";
    lines.push(!moving && latest?.multiple ? `${state}   Automatic rules` : `${state}   ${from} → ${to}`);
    if (moving && brief && process.stdout.isTTY) lines.push(`${JSON.stringify(latest.current)} · ${gb(moving.bytes)}`);
  }
  if (brief) {
    if (moving) lines.push(`${latest.completed} of ${latest.count} files moved · ${gb(latest.transferred)} verified`);
    else if (!active) { if (!route) lines.push("Stopped"); }
    else if (until) lines.push(`Paused until ${new Date(until).toLocaleString()}`);
    else if (latest?.outcome === "working")
      lines.push(`Archiving to iCloud · ${latest.completed}/${latest.count} files verified and off disk`);
    else if (!space.gap) lines.push("Monitoring");
    else if (!latest || latest.target !== policy.keepFree || latest.outcome === "ready") lines.push(label);
    else if (!(possible===0 && latest.note==="No eligible Downloads videos.")) lines.push(latest.note);
    return lines.join("\n");
  }
  lines.push("",`${label}${active ? " · checks every 5 min" : ""}`);
  if (until) lines.push(`Paused until ${new Date(until).toLocaleString()} · any current file finishes first`);
  if (latest) {
    const live = latest.outcome === "working";
    lines.push(`${live ? "In progress" : "Last check"} · ${new Date(latest.at).toLocaleString()}`);
    lines.push(render(live ? { ...latest, free: available, reserved: held, gap: Math.max(0, latest.target + held - available) } : latest, false));
  } else lines.push("Waiting for first check");
  if (rows.length) lines.push("", "Monitored folders · usage / budget");
  if (!brief) for (const row of rows) {
    const value = row.error ?? `${gb(row.used!)} / ${gb(row.limit!)}${row.over ? " · over budget" : ""}`;
    lines.push(`${row.name}: ${value}${"foreground" in row ? " (foreground only)" : ""} · ${row.response?.label ?? "Alert"}`);
  }
  return lines.join("\n");
}
export function stop() {
  if (snapshot()?.outcome === "working") throw new Error("A file is in progress. Use room pause 1h and stop after it finishes.");
  if (loaded()) execFileSync("/bin/launchctl", ["bootout", `${domain}/${label}`]);
  if (existsSync(plist)) unlinkSync(plist);
  return "Stopped. Login startup disabled.";
}
export function start(setting: Mode) {
  if (loaded()) throw new Error("Already running. Use room stop before changing mode.");
  if (setting !== "monitor" && !policy.downloads && !(setting==="target" &&
      (automaticRoutes().length || Object.values(rules()).some(r=>r.mode==="automatic"))))
    throw new Error("No archive rule. Review room config or use room start for monitoring only.");
  init();
  mkdirSync(join(home, "Library/LaunchAgents"), { recursive: true });
  const args = [process.execPath, fileURLToPath(new URL("./tick.ts", import.meta.url))];
  if (setting === "target") args.push("--until-target");
  if (setting === "daily") args.push("--auto");
  const text = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array>${args.map(a => `<string>${xml(a)}</string>`).join("")}</array>
<key>RunAtLoad</key><true/>
<key>StartInterval</key><integer>300</integer>
<key>ProcessType</key><string>Background</string>
<key>StandardErrorPath</key><string>${xml(file("error.log"))}</string>
</dict></plist>`;
  writeFileSync(plist, text, { flag: "wx", mode: 0o600 });
  try { execFileSync("/bin/launchctl", ["bootstrap", domain, plist]); }
  catch (error) { unlinkSync(plist); throw error; }
  return `Started · ${describe(setting)} · every 5 minutes`;
}
