import { check } from "./service.ts";
import { saveScreen, scanArchive } from "./audit.ts";

check(process.argv[2] === "--until-target" ? "target" : process.argv[2] === "--auto" ? "daily" : "monitor",()=>{
  try {
    const archive=scanArchive();
    if (archive.count!==null) saveScreen("archive",archive);
  } catch { /* A foreground scan can still run if launchd lacks access. */ }
});
