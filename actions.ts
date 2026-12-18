import { bytes, duration, type BudgetRule, type Response } from "./room.ts";

export const folders = ["Downloads","Desktop","Movies","ZIPs","Cap","Ableton"] as const;
export type Folder = typeof folders[number];
export function location(folder:Folder="Downloads") {
  if (!folders.includes(folder)) throw new Error("Unsupported archive folder");
  const from=folder==="ZIPs" ? "~/Downloads" : folder==="Cap" ? "~/Library/Application Support/so.cap.desktop/recordings" :
    folder==="Ableton" ? "~/Music/Ableton/Live Recordings" : `~/${folder}`;
  return {from,to:`iCloud Drive/Room/${folder}`};
}
export function budgetRoutes(budgets:BudgetRule[]) {
  const seen=new Set<string>();
  return budgets.flatMap(b=>{
    const action=b.onOver;
    if (!action) return [];
    if (action.kind==="review") {
      if (!action.label?.trim() || !action.detail?.trim() || (action.batch!==undefined && !/^[a-z][a-z0-9-]*$/.test(action.batch)))
        throw new Error(`Invalid review action for ${b.name}`);
      return [];
    }
    const folder=folders.find(f=>f===b.from.pattern);
    if (action.kind!=="archive" || !["review","automatic"].includes(action.mode) ||
        b.from.kind!=="folders" || b.from.root!=="~" || !(folder==="Desktop" || folder==="Movies") ||
        !action.files?.length || action.files.some(p=>p!=="*.mov" && p!=="*.mp4") ||
        duration(action.after)<duration("30d"))
      throw new Error("Budget archives require ~/Desktop or ~/Movies, MOV/MP4, at least 30 days and explicit review or automatic mode.");
    if (seen.has(folder)) throw new Error(`Duplicate budget archive for ${folder}`);
    seen.add(folder);
    return [{...location(folder),folder,budget:b,mode:action.mode,olderThan:action.after,files:action.files,
      minimum:action.minimum===undefined ? 1 : bytes(action.minimum),skip:action.skip}];
  });
}
export type BudgetRoute = ReturnType<typeof budgetRoutes>[number];
export function responseText(action:Response|undefined, folder:string, automatic=false) {
  if (!action) return {label:"Alert",detail:"No action configured."};
  if (action.kind==="review") return {label:action.label,detail:action.detail,batch:action.batch};
  const label=action.mode==="review" ? "Review archive" : automatic ? "Auto archive" : "Archive off";
  return {label,detail:`${action.files.join(", ")} older than ${action.after}${action.minimum ? ` · ≥ ${action.minimum}` : ""} → iCloud Drive/Room/${folder}`};
}
