import { lstatSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const localConfig = new URL("./room.local.ts", import.meta.url);
export const hasLocalConfig = !!lstatSync(localConfig, { throwIfNoEntry: false });
const source = hasLocalConfig ? localConfig : new URL("./room.run.ts", import.meta.url);
export const configName = hasLocalConfig ? "room.local.ts" : "room.run.ts";
export const configPath = fileURLToPath(source);

// A broken personal rule must stop the run, never fall back to the example archive.
const config: typeof import("./room.run.ts") = await import(source.href);
export default config.default;
