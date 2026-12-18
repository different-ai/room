import { lstatSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { bytes } from "./room.ts";
import { hasLocalConfig, localConfig } from "./config.ts";

export const setupPrompt = `Set up https://github.com/different-ai/room/tree/main on my Mac.
Follow AGENTS.md. Aim to keep 100 GB free. Find what keeps growing
and tailor the folder budgets to this Mac. Show me a read-only plan
with recurring rules, one-time options and any remaining gap.
Ask before moving files, cleaning up or starting a background service.`;

export const setupMessage = `Paste this into your agent CLI to get started:\n\n${setupPrompt}\n\nCopy: node cli.ts setup --copy`;

const launchAgent = join(homedir(), "Library/LaunchAgents/local.room.monitor.plist");
export function firstRun() {
  return !hasLocalConfig && !lstatSync(launchAgent, { throwIfNoEntry: false });
}

const folders = [
  ["Downloads", "Downloads", "25 GB"],
  ["Movies", "Movies", "50 GB"],
  ["Chrome", "Library/Application Support/Google/Chrome", "10 GB"],
  ["OpenCode", ".local/share/opencode/worktree", "150 GB"],
  ["Codex", ".codex/worktrees", "150 GB"],
] as const;

export function initConfig(target = "100 GB") {
  if (!firstRun()) throw new Error("A local config or login service already exists. Review it with room config and room status.");
  bytes(target as Parameters<typeof bytes>[0]);
  const lines = [
    'import { Local, Room } from "./policy.ts";', "",
    'export default Room.run("My Mac", function* () {',
    `  const mac = yield* Local.Disk("Internal", { keepFree: ${JSON.stringify(target)} });`,
  ];
  for (const [name, folder, limit] of folders) {
    try {
      if (!lstatSync(join(homedir(), folder), { throwIfNoEntry: false })?.isDirectory()) continue;
    } catch { continue; }
    lines.push("", `  yield* mac.budget("${name}", { path: "~/${folder}", limit: "${limit}" });`);
  }
  lines.push("});", "");
  writeFileSync(localConfig, lines.join("\n"), { flag: "wx", mode: 0o600 });
  return `Created room.local.ts · ${target} free-space target · monitoring rules only.\nPreview: node cli.ts plan`;
}
