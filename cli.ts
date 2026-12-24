#!/usr/bin/env node
import { homedir } from "node:os";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { audit, budgetActions, printAudit, scanArchive } from "./audit.ts";
import { printOverview } from "./overview.ts";
import { copyPrompt, spacePrompt } from "./prompt.ts";
import { mode, status, render as describeRun, start, stop } from "./service.ts";
import { budgetQueue, history, pause, pin, preview, restore, run } from "./engine.ts";
import { bytes, duration } from "./room.ts";
import { parseArgs, stripVTControlCharacters } from "node:util";
import policy, { configPath } from "./config.ts";
import { firstRun, initConfig, setupMessage, setupPrompt } from "./setup.ts";
import macbook from "./examples/macbook.ts";
import { plan } from "./plan.ts";

const usage = `Room  /  Storage as code

  room                        Live free space and progress
  room setup [--copy]         Show or copy the one-prompt setup for your agent CLI
  room init [--keep-free "75 GB"]  Create a personal monitor-only config (default: 100 GB)
  room studio [demo]          Native storage map or sample replay
  room tui                    Interactive dashboard in Terminal; snapshot in captured output
  room timeline [h|d|w|m]     Free space and completed actions over 1h, 24h, 7d or 30d
  room prompt [--copy]        Show or copy a prompt to find space and draft new rules
  room audit                  Check cloud capacity, transfer evidence and rule coverage
  room actions [--json]       Preview folder responses and over-budget video queues
  room maintenance            Preview configured cleanup rules without deleting
  room actions --list <name>  List potential video transfers for one folder budget
  room discover [--with-review]  Find older file groups outside the current rule (read-only)
  room config                 Show the active TypeScript config
  room recovery               Review private recovery batches and forecast free space
  room recovery --list <batch>        List eligible paths, largest first
  room recovery --reveal <batch> [rank]   Select candidates in Finder
  room start                  Monitor at login and every five minutes
  room start --until-target   Run enabled archive routes to iCloud until target
  room start --auto           Limited mode: one batch up to 1 GB per 24 hours
  room make 20GB              Reach 20 GB total free under the active rule
  room make 20GB --dry-run    Preview without moving files (also supports --json)
  room status                 Progress and storage budgets
  room pause 2h / room resume Pause between files or resume on the next check
  room pin <path>             Exclude a video, ZIP or project; undo with room unpin <path>
  room history                Show transfer IDs and outcomes
  room restore last           Restore the latest move or specify its ID; pins the copy
  room stop                   Disable background checks and login startup

  node cli.ts plan             Compare this Mac with the active config
  node cli.ts plan --macbook   Check video exports and test worktrees
  node cli.ts plan --details   Include matching paths
  node cli.ts plan --json      Print a machine-readable summary

  room plan --downloads --details    Review a manual batch (up to 3 files, 1 GB)
  room plan --downloads --all        All eligible files, read-only
  node cli.ts apply --downloads --id <plan-id>   Move that verified batch and release downloads`;

const color = Boolean(process.stdout.isTTY && !("NO_COLOR" in process.env));
const ink = (code: string, text: string) => color ? `\x1b[${code}m${text}\x1b[0m` : text;
const dim = (text: string) => ink("2", text);
const clean = (s: string) => stripVTControlCharacters(s).replace(/[\x00-\x1f\x7f]/g, "?");
const gb = (n: number) => n === 0 ? "0 GB" : n < 1e8 ? `${Math.ceil(n / 1e6)} MB` : `${(n / 1e9).toFixed(1)} GB`;
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

function render(result: ReturnType<typeof plan>, details: boolean) {
  const lines = ["", `  ${ink("1;36", "room")}  /  ${result.name}    ${dim("READ-ONLY PLAN")}`, ""];
  const targets = new Map<string, string>();
  for (const row of result.rows) if (row.kind === "target") targets.set(row.name, row.label);
  for (const disk of result.rows) {
    if (disk.kind !== "disk") continue;
    const filled = Math.min(24, Math.round(24 * disk.free / disk.target));
    const bar = ink("36", "━".repeat(filled)) + dim("─".repeat(24 - filled));
    lines.push(`  ${ink("1", disk.name)}   ${gb(disk.free)} free  /  ${gb(disk.target)} target`,
      `  ${bar}  ${disk.shortfall ? ink("33", `${gb(disk.shortfall)} short`) : ink("32", "Target met")}`, "");
    for (const row of result.rows) {
      if (!("items" in row) || !row.items || row.disk !== disk.name) continue;
      const mark = row.kind === "archive" ? ink("36", "↗") : row.over ? ink("33", "!") : ink("32", "✓");
      const text = row.kind === "archive"
        ? `${count(row.items.length, "file")} · ${row.after} or older → ${targets.get(row.to)}`
        : `${count(row.items.length, "folder")} · ${gb(row.limit)} budget · ${row.over ? `${gb(row.over)} over` : "within budget"}`;
      lines.push(`  ${mark}  ${ink("1", row.name.padEnd(21))} ${gb(row.used).padStart(9)}`, `     ${dim(text)}`);
      if (details) {
        for (const item of row.items) {
          const path = item.path.startsWith(homedir() + "/") ? "~" + item.path.slice(homedir().length) : item.path;
          lines.push(`     ${gb(item.bytes).padStart(9)}  ${clean(path)}`);
        }
      }
      lines.push("");
    }
  }
  lines.push(dim("  Sizes are estimates, not guaranteed savings. Nothing changed."), "");
  return lines.join("\n");
}

let machine = false;
try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { auto: { type: "boolean" }, "until-target": { type: "boolean" }, "dry-run": { type: "boolean" },
      all: { type: "boolean" }, downloads: { type: "boolean" }, id: { type: "string" }, macbook: { type: "boolean" },
      copy: { type: "boolean" }, "keep-free": { type: "string" },
      list: { type:"string" }, reveal: { type:"string" },
      "with-review": { type:"boolean" },
      json: { type: "boolean" }, details: { type: "boolean" }, help: { type: "boolean", short: "h" } },
  });
  machine = !!values.json;
  const [cmd, arg] = positionals;
  function expect(n: number, ...allowed: string[]) {
    if (positionals.length !== n || Object.keys(values).some(k => !allowed.includes(k)))
      throw new Error("Unexpected arguments. See room --help.");
  }
  if (values.help) console.log(usage);
  else if(cmd==="timeline") {
    expect(arg===undefined?1:2,"json");
    const {readLedger}=await import("./space-log.ts");
    const {ranges,period,timelineRows}=await import("./timeline.ts");
    const {free,reserved}=await import("./storage.ts");
    const range=(arg??"h") as keyof typeof ranges;
    if(!Object.hasOwn(ranges,range)) throw new Error("Choose h, d, w or m.");
    const current={at:Date.now(),free:free()},goal=policy.keepFree+reserved(),ledger=readLedger(current.at);
    if(machine) console.log(JSON.stringify({goal,...period(ledger,current,range)},null,2));
    else {
      const width=Math.max(48,Math.min(116,process.stdout.columns||96));
      const rgb=(c:string)=>c.match(/[\da-f]{2}/gi)!.map(x=>parseInt(x,16)).join(";");
      console.log(timelineRows(ledger,current,goal,range,width,32,undefined,false).map(row=>row.map(([s,c,strong,bg])=>{
        if(!color || (!s.trim() && !bg)) return s;
        return ink(`${strong?"1;":""}38;2;${rgb(c)}${bg?";48;2;"+rgb(bg):""}`,s);
      }).join("")).join("\n"));
    }
  }
  else if (cmd==="maintenance") {
    expect(1,"json");
    const {maintain}=await import("./maintenance.ts");
    const report=maintain(policy.keepFree);
    if(machine) console.log(JSON.stringify(report,null,2));
    else {
      console.log("Preview · no deletion");
      for (const row of report) console.log(`${row.kind}: ${row.error ?? `${row.items} candidates · ${gb(row.private)} potential before verification`}`);
    }
  }
  else if (cmd==="actions" && values.list!==undefined) {
    expect(1,"list");
    const route=policy.routes.find(r=>r.budget.name===values.list);
    if (!route) throw new Error("Use the exact name of a video archive budget from room actions.");
    const queue=budgetQueue(route);
    console.log(`Preview only · ${queue.items.length} candidates before quota · ${route.from} → ${route.to}`);
    for (const item of queue.items) console.log(`${gb(item.allocated)}  ${clean(item.name)}`);
  }
  else if (cmd==="actions") {
    expect(1,"json");
    const report=budgetActions();
    if (machine) console.log(JSON.stringify(report,null,2));
    else {
      console.log("Room · read-only preview · folder actions when over budget");
      for (const r of report.rows) {
        const state=r.over==null ? "usage unknown" : r.over ? `${gb(r.over)} over` : "within budget";
        console.log(`\n${clean(r.name)} · ${state} · ${clean(r.label)}\n  ${clean(r.detail)}`);
        if ("count" in r) console.log(`  ${r.count} candidates · ${r.potential==null ? "quota unknown" : gb(r.potential)+" potential"} · ${r.conflicts} conflicts · ${r.quotaSkips ?? "?"} quota skips`);
        if (r.batch) console.log(r.batch==="temp"?"  room maintenance":`  room recovery --list ${r.batch}`);
      }
    }
  }
  else if (cmd === "discover") {
    expect(1,"json","with-review");
    const {discover}=await import("./recovery.ts");
    await discover(policy.keepFree,policy.patterns,!!values["with-review"],machine,policy.routes.filter(r=>r.mode==="automatic"));
  }
  else if (cmd === "recovery") {
    const { reviewLocal } = await import("./recovery.ts");
    if (values.list !== undefined) {
      expect(1,"list");
      await reviewLocal(["--list",values.list]);
    } else if (values.reveal !== undefined) {
      expect(arg===undefined ? 1 : 2,"reveal");
      await reviewLocal(["--reveal",values.reveal,...positionals.slice(1)]);
    } else {
      expect(1,"json");
      await reviewLocal(machine ? ["--json"] : []);
    }
  }
  else if (cmd === "setup") {
    expect(1,"copy");
    if (values.copy) {
      try { copyPrompt(setupPrompt); }
      catch { throw new Error("Could not copy. Use node cli.ts setup to print the prompt."); }
      console.log("Copied. Paste this into your agent CLI to get started.");
    } else console.log(setupMessage);
  }
  else if (cmd === "init") {
    expect(1,"keep-free");
    console.log(initConfig(values["keep-free"]));
  }
  else if (cmd === "prompt") {
    expect(1,"copy");
    const space = scanArchive();
    if (!values.copy) console.log(spacePrompt(space));
    else {
      try { copyPrompt(space); }
      catch { throw new Error("Could not copy. Use room prompt to print the text."); }
      console.log("Prompt copied. Paste it into your agent to draft new rules.");
    }
  }
  else if (cmd === "studio") {
    expect(arg===undefined?1:2);
    if (arg!==undefined && arg!=="demo") throw new Error("Usage: room studio [demo]");
    const {studio}=await import("./studio.ts");
    await studio(arg==="demo");
  }
  else if (cmd === "tui" && process.stdin.isTTY && process.stdout.isTTY) {
    expect(1);
    const arch = process.arch === "arm64" ? "aarch64" : "x64";
    let bun: string;
    try { bun = fileURLToPath(import.meta.resolve(`@oven/bun-darwin-${arch}/bin/bun`)); }
    catch { throw new Error("Install the dashboard with pnpm install in the Room directory."); }
    const r = spawnSync(bun,
      [fileURLToPath(new URL("./tui.ts", import.meta.url)), process.execPath], { stdio:"inherit" });
    if (r.error) throw new Error(`Cannot launch the dashboard: ${r.error.message}`);
    if (r.signal) throw new Error(`Dashboard stopped (${r.signal})`);
    process.exitCode = r.status ?? 1;
  }
  else if (cmd === "audit" || cmd === "tui") {
    if (cmd === "audit") expect(1,"json");
    else expect(1);
    const result = audit(cmd === "tui");
    console.log(machine ? JSON.stringify(result) : cmd === "tui" ? printOverview(result) : printAudit(result));
  }
  else if (cmd === "config") {
    expect(1);
    process.stdout.write(readFileSync(configPath, "utf8"));
  }
  else if (!cmd || cmd === "status") {
    expect(cmd ? 1 : 0, "json");
    console.log(status(machine,!cmd));
    if (!cmd && !machine && firstRun()) console.log(`\n${setupMessage}`);
  } else if (cmd === "start") {
    expect(1,"auto","until-target");
    if (values.auto && values["until-target"]) throw new Error("Choose one mode.");
    console.log(start(values["until-target"] ? "target" : values.auto ? "daily" : "monitor"));
  } else if (cmd === "stop") { expect(1); console.log(stop()); }
  else if (cmd === "pause" || cmd === "resume") {
    expect(cmd === "pause" ? 2 : 1);
    console.log(pause(cmd === "pause" ? duration(arg as Parameters<typeof duration>[0]) : 0));
  } else if (cmd === "pin" || cmd === "unpin") {
    expect(2);
    console.log(pin(arg,cmd === "unpin"));
  } else if (cmd === "restore") {
    expect(2);
    console.log(restore(arg));
  } else if (cmd === "history") {
    expect(1,"json");
    const rows = history();
    console.log(machine ? JSON.stringify(rows) : rows.map(r => `${r.at}  ${r.id}  ${r.event.padEnd(9)}  ${gb(r.bytes)}  ${clean(r.name)}`).join("\n") || "No moves yet.");
  } else if (cmd === "make" || cmd === "apply") {
    if (cmd === "apply") {
      expect(1,"downloads","id","json");
      if (!values.downloads || !/^[0-9a-f]{20}$/.test(values.id ?? "")) throw new Error("Use apply --downloads --id <plan-id>");
    } else expect(2,"json","dry-run");
    const target = cmd === "apply" ? 0 : bytes(arg.toUpperCase().replace(/^([\d.]+)\s*/, "$1 ") as Parameters<typeof bytes>[0]);
    const result = run(cmd === "apply" ? "target" : mode(), target, { id: values.id, dry: values["dry-run"] });
    console.log(machine ? JSON.stringify(result) : describeRun(result));
    if (!["ready","preview"].includes(result.outcome)) process.exitCode = 2;
  } else if (cmd === "plan" && values.downloads) {
    expect(1,"downloads","all","details","json");
    const p = preview(!values.all);
    if (machine) console.log(JSON.stringify(p));
    else {
      if (!values.all || values.details) for (const item of p.items) console.log(`${gb(item.bytes)}  ${clean(item.name)}`);
      console.log(`${p.count} files · ${gb(p.bytes)} → iCloud Drive/Room/Downloads · ${p.conflicts} conflicts skipped`);
      if (!values.all && p.count) console.log(`Plan ${p.id}`);
    }
  } else if (cmd === "plan") {
    expect(1,"json","macbook","details");
    const result = plan(values.macbook ? macbook : policy.stack);
    if (values.json) {
      const rows = result.rows.map(row => {
        if (!row.items || values.details) return row;
        const { items, ...summary } = row;
        return { ...summary, count: items.length };
      });
      console.log(JSON.stringify({ ...result, rows }, null, 2));
    } else console.log(render(result, !!values.details));
  } else throw new Error("Unknown command. See room --help.");
} catch (error) {
  const message = clean(error instanceof Error ? error.message : String(error));
  if (machine) console.log(JSON.stringify({ outcome: "blocked", note: message }));
  else console.error(`room: ${message}`);
  process.exitCode = 1;
}
