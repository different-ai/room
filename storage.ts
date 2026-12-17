import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { closeSync, constants, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statfsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { bytes } from "./room.ts";

export const state = join(homedir(), "Library/Application Support/Room");
export const file = (name: string) => join(state, name);
export const hash = (s: string) => createHash("sha256").update(s).digest("hex");
export const read = (path: string) => readFileSync(path, "utf8");
export const free = () => { const fs = statfsSync(homedir()); return fs.bavail * fs.bsize; };
export const gb = (n: number) => n > 0 && n < 1e8 ? `${Math.ceil(n / 1e6)} MB` : `${(n / 1e9).toFixed(2)} GB`;
export const init = () => mkdirSync(state, { recursive: true, mode: 0o700 });
export function save(path: string, text: string) {
  const tmp = `${path}.${randomUUID()}`;
  writeFileSync(tmp, text, { mode: 0o600, flag: "wx", flush: true });
  renameSync(tmp, path);
}
export function lock<T>(name: string, run: (fd: number) => T): T {
  init();
  const fd = openSync(file(name), constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
  try {
    const r = spawnSync("/usr/bin/lockf", ["-st", "0", "3"], { stdio: ["ignore", "ignore", "ignore", fd] });
    if (r.status !== 0) throw new Error(r.status === 75 ? "Room is busy. Check room status." : "Cannot lock Room state");
    return run(fd);
  } finally { closeSync(fd); }
}

const leases = file("leases");
export function reserved(now = Date.now()) {
  if (!existsSync(leases)) return 0;
  let sum = 0;
  for (const name of readdirSync(leases).filter(n => n.endsWith(".json"))) {
    const { expires, size } = JSON.parse(read(join(leases, name)));
    if (Number.isSafeInteger(size) && size > 0 && expires > now) sum += size;
  }
  return sum;
}

/** Cooperative reservations for Room-aware jobs. No disk blocks are preallocated. */
export async function reserve<T>(size: Parameters<typeof bytes>[0], task: () => Promise<T> | T) {
  const amount = bytes(size);
  const path = join(leases, randomUUID() + ".json");
  const renew = () => save(path, JSON.stringify({ size: amount, expires: Date.now() + 300_000 }));
  lock("leases.lock", () => {
    mkdirSync(leases, { recursive: true, mode: 0o700 });
    if (free() - reserved() < amount) throw new Error("Insufficient unreserved space");
    renew();
  });
  const timer = setInterval(renew, 60_000);
  try { return await task(); }
  finally { clearInterval(timer); rmSync(path, { force: true }); }
}
