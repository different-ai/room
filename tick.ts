import { check } from "./service.ts";
import { saveScreen, scanArchive } from "./audit.ts";
import policy from "./config.ts";
import { maintain } from "./maintenance.ts";
import { snapshot } from "./engine.ts";
import { recordSpace } from "./space-log.ts";
import { free } from "./storage.ts";

recordSpace(free());
// A foreground run has the same lock. Never start a competing check.
if (snapshot()?.outcome==="working") process.exit(0);
if (process.argv[2]==="--until-target") maintain(policy.keepFree,true);

check(process.argv[2] === "--until-target" ? "target" : process.argv[2] === "--auto" ? "daily" : "monitor",()=>{
  try {
    const archive=scanArchive();
    if (archive.count!==null) saveScreen("archive",archive);
  } catch { /* A foreground scan can still run if launchd lacks access. */ }
});
