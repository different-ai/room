import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const swiftSource = fileURLToPath(new URL("./archive.swift", import.meta.url));
const build = fileURLToPath(new URL("./.room-build/", import.meta.url));

// A changed safety check must never run through a stale helper.
export function nativePath() {
  const digest = createHash("sha256").update(readFileSync(swiftSource)).digest("hex");
  return join(build, `archive-${process.arch}-${digest}`);
}

if (import.meta.main) {
  mkdirSync(build, { recursive:true, mode:0o700 });
  const destination = nativePath();
  const temporary = join(build,randomUUID());
  execFileSync("/usr/bin/swiftc", ["-O",swiftSource,"-o",temporary], { stdio:"inherit" });
  if (nativePath() !== destination) throw new Error("Archive source changed during build. Run again.");
  renameSync(temporary,destination);
  console.log("Native archive helper ready.");
}
