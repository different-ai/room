#!/usr/bin/env node
import { homedir } from "node:os";
import { parseArgs, stripVTControlCharacters } from "node:util";
import policy from "./room.run.ts";
import macbook from "./examples/macbook.ts";
import { plan } from "./plan.ts";

const usage = `Room  /  Storage as code

  node cli.ts plan             Compare this Mac with room.run.ts
  node cli.ts plan --macbook   Check video exports and test worktrees
  node cli.ts plan --details   Include matching paths
  node cli.ts plan --json      Print a machine-readable summary

  Preview only. No uploads, removals or changes to quotas.`;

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

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { macbook: { type: "boolean" }, json: { type: "boolean" }, details: { type: "boolean" }, help: { type: "boolean", short: "h" } },
  });
  if (values.help) console.log(usage);
  else {
    if (positionals.length > 1 || (positionals.length && positionals[0] !== "plan"))
      throw new Error("Only plan is supported. Try --help.");
    const result = plan(values.macbook ? macbook : policy.stack);
    if (values.json) {
      const rows = result.rows.map(row => {
        if (!row.items || values.details) return row;
        const { items, ...summary } = row;
        return { ...summary, count: items.length };
      });
      console.log(JSON.stringify({ ...result, rows }, null, 2));
    } else console.log(render(result, !!values.details));
  }
} catch (error) {
  console.error(`room: ${clean(error instanceof Error ? error.message : String(error))}`);
  process.exitCode = 1;
}
