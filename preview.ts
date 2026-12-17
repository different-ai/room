#!/usr/bin/env node
import { plan } from "./plan.ts";
import policy from "./config.ts";
import studio from "./examples/studio.ts";

const color = (rgb: string, text: string) =>
  process.stdout.isTTY ? `\x1b[1;38;2;${rgb}m${text}\x1b[0m` : text;

const mode = process.argv.slice(2).join(" ");
if (mode === "budgets") {
  for (const row of plan(policy.stack).rows) {
    if (row.kind === "budget" && row.used !== undefined && row.limit !== undefined) {
      console.log(`${row.name.padEnd(10)} ${(row.used / 1e9).toFixed(1)} GB / ${row.limit / 1e9} GB`);
    }
  }
} else if (!mode || mode === "plan") {
  const result = studio.preview("40 GB", [
    { name: "Intro.mov", ageDays: 46, pinned: false },
    { name: "Trailer.mp4", ageDays: 34, pinned: true },
    { name: "Edit.mov", ageDays: 2, pinned: false },
  ]);
  console.log(`\nVideo   ${result.used} / ${result.limit}   ${color("132;70;199", `${result.percent}% full`)}`);
  console.log();
  for (const file of result.rows) {
    const label = color(file.action === "Move" ? "0;126;100" : "92;105;121", file.action);
    const age = `${file.ageDays} days old`.padStart(11);
    console.log(`${label}    ${file.name.padEnd(14)}${age}${file.pinned ? "   Pinned" : ""}`);
  }
  if (result.rows.some(row => row.action === "Move")) {
    console.log(`\nTo      ${color("0;126;100", result.destination!)}`);
  }
  console.log("\nSample files · Nothing moved.");
} else {
  throw new Error("Use plan for the example or budgets for a read-only scan.");
}
