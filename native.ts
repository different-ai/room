import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";

export const swiftSource = fileURLToPath(new URL("./archive.swift", import.meta.url));
const build = fileURLToPath(new URL("./.room-build/", import.meta.url));

// A changed safety check must never run through a stale helper.
export function nativePath() {
  const digest = createHash("sha256").update(readFileSync(swiftSource)).digest("hex");
  return join(build, `archive-${process.arch}-${digest}`);
}

if (import.meta.main) {
  mkdirSync(build, { recursive:true, mode:0o700 });
  const temporary = join(build,randomUUID());
  if (process.argv[2]==="--launcher") {
    const arch=process.arch==="arm64" ? "aarch64" : "x64";
    const bun=fileURLToPath(import.meta.resolve(`@oven/bun-darwin-${arch}/bin/bun`));
    const paths={ROOT:import.meta.dirname,HOME:homedir(),NODE:process.execPath,BUN:bun};
    const defines=Object.entries(paths).map(([name,path])=>`-DROOM_${name}=${JSON.stringify(path)}`);
    execFileSync("/usr/bin/clang",["-O2","-Wall","-Werror",...defines,join(import.meta.dirname,"launcher.c"),
      "-lsqlite3","-o",temporary],{stdio:"inherit"});
    renameSync(temporary,join(build,"room"));
    console.log("Native launcher ready in .room-build/room.");
  } else {
    const destination = nativePath();
    execFileSync("/usr/bin/swiftc", ["-O",swiftSource,"-o",temporary], { stdio:"inherit" });
    if (nativePath() !== destination) throw new Error("Archive source changed during build. Run again.");
    renameSync(temporary,destination);
    console.log("Native archive helper ready.");
  }
}
