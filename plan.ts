import { execFileSync } from "node:child_process";
import { lstatSync, readdirSync, realpathSync, statfsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, matchesGlob, relative, resolve } from "node:path";
import { bytes, duration, type Folders, type Stack } from "./room.ts";

function absolute(path: string) {
  if (path === "~") return homedir();
  if (path.startsWith("~/")) return resolve(homedir(), path.slice(2));
  if (!isAbsolute(path)) throw new Error(`Use ~ or an absolute path: ${path}`);
  return resolve(path);
}

function folders(from: Folders) {
  const root = absolute(from.root);
  const starts = from.kind === "folders" ? [root] : execFileSync(
    "git", ["--no-optional-locks", "-C", root, "worktree", "list", "--porcelain", "-z"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  ).split("\0").filter(field => field.startsWith("worktree ")).map(field => field.slice(9));

  let paths = [...new Set(starts.map(p => realpathSync(p)))];
  for (const segment of from.pattern.split("/")) {
    paths = paths.flatMap(parent => {
      if (!/[*?[\]{}()]/.test(segment)) {
        const path = join(parent, segment);
        return lstatSync(path, { throwIfNoEntry: false })?.isDirectory() ? [path] : [];
      }
      return readdirSync(parent, { withFileTypes: true })
        .filter(entry => entry.isDirectory() && matchesGlob(entry.name, segment))
        .map(entry => join(parent, entry.name));
    });
  }
  return [...new Set(paths)].sort();
}

function measure(paths: string[], deadline?:number) {
  const rows: { path: string; bytes: number }[] = [];
  for (let index = 0; index < paths.length; index += 128) {
    const batch = paths.slice(index, index + 128);
    if (batch.some(p => /[\r\n]/.test(p))) throw new Error("Unsupported line break in path");
    const timeout=deadline===undefined ? undefined : Math.ceil(deadline-performance.now());
    if (timeout!==undefined && timeout<=0) throw new Error("Budget scan timed out");
    const text = execFileSync("/usr/bin/du", ["-skx", ...batch], {
      encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout, killSignal:"SIGKILL",
    });
    const lines = text.trimEnd().split("\n");
    if (lines.length !== batch.length) throw new Error("Incomplete disk measurement");
    for (const [i, line] of lines.entries()) {
      const size = Number.parseInt(line, 10) * 1024;
      if (!Number.isSafeInteger(size) || size < 0) throw new Error("Invalid disk measurement");
      rows.push({ path: batch[i], bytes: size });
    }
  }
  return rows;
}

export function plan(stack: Stack, now = Date.now(), deadline?:number) {
  const claimed = new Set<string>();
  const claim = (path: string) => {
    for (const prev of claimed) {
      if (path === prev || path.startsWith(prev + "/") || prev.startsWith(path + "/"))
        throw new Error("Overlapping sources. Give each file or folder a single policy.");
    }
    claimed.add(path);
  };
  const rows = stack.resources.map(r => {
    if (r.kind === "disk") {
      const fs = statfsSync(absolute(r.path));
      const free = fs.bavail * fs.bsize;
      return { kind: r.kind, name: r.name, free, target: bytes(r.keepFree), shortfall: Math.max(0, bytes(r.keepFree) - free) };
    }
    if (r.kind === "target") {
      const label = r.provider === "iCloud" ? `iCloud Drive/${r.path}` : r.path;
      return { kind: r.kind, name: r.name, provider: r.provider, label };
    }
    const device = statSync(absolute(r.disk.path)).dev;
    const checkDisk = (path: string) => {
      if (statSync(path).dev !== device) throw new Error(`${r.name} spans disks; declare another disk.`);
    };
    if (r.kind === "budget") {
      const paths = folders(r.from);
      for (const p of paths) { checkDisk(p); claim(p); }
      const items = measure(paths,deadline);
      const used = items.reduce((sum, item) => sum + item.bytes, 0);
      const limit = bytes(r.limit);
      return { kind: r.kind, name: r.name, disk: r.disk.name, used, limit, over: Math.max(0, used - limit), items };
    }
    const cutoff = now - duration(r.after);
    const items: { path: string; bytes: number; modified: number }[] = [];
    for (const source of r.from.roots) {
      const root = realpathSync(absolute(source));
      checkDisk(root);
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (!entry.isFile() || entry.name.startsWith(".")) continue;
        if (!r.from.patterns.some(pattern => matchesGlob(entry.name.toLowerCase(), pattern.toLowerCase()))) continue;
        const path = join(root, entry.name);
        const file = lstatSync(path);
        if (!file.isFile() || file.nlink !== 1 || !file.blocks || Math.max(file.birthtimeMs, file.mtimeMs) > cutoff) continue;
        if (r.to.provider === "folder" && !relative(absolute(r.to.path), path).startsWith(".."))
          throw new Error(`${r.name} already contains files in its destination.`);
        claim(path);
        items.push({ path, bytes: file.blocks * 512, modified: file.mtimeMs });
      }
    }
    items.sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path));
    return { kind: r.kind, name: r.name, disk: r.disk.name, to: r.to.name, after: r.after,
      used: items.reduce((sum, item) => sum + item.bytes, 0), items };
  });
  return { name: stack.name, mode: "preview", rows };
}
