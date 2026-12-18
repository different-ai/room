import { bytes, duration, Local, Room as Graph, type ArchiveFile } from "./room.ts";
export { Apple, Local } from "./room.ts";
import { reserve } from "./storage.ts";
import { budgetRoutes } from "./actions.ts";

type Size = Parameters<typeof bytes>[0];
type Video = ArchiveFile;
type Archive = {
  at: `${number}%`;
  olderThan: Parameters<typeof duration>[0];
  skip?: (file: Readonly<Video>) => boolean;
  to: string;
};
type VideoBudget = Size | { limit: Size; archive: Archive };
type Filter = Pick<Archive, "olderThan" | "skip">;
type Original = { Chrome: Size; Video: VideoBudget; Agents: Size; keepFree?: Size; downloads?: Filter };
type Config = {
  keepFree: Size;
  whenLow?: Filter & {
    from: "~/Downloads";
    files: readonly ("*.mov" | "*.mp4")[];
    to: "iCloud Drive/Room/Downloads";
  };
  monitor?: Record<string, { path: string; limit: Size }>;
};

function validateRoute(from: string, to: string, files: readonly string[]) {
  if (from !== "~/Downloads" || to !== "iCloud Drive/Room/Downloads" ||
      !files?.length || files.some(p => p !== "*.mov" && p !== "*.mp4"))
    throw new Error("Only Downloads .mov/.mp4 files → iCloud Drive/Room/Downloads are supported.");
}

export const Room = {
  run(name: string, build: Parameters<typeof Graph.Stack>[1]) {
    const graph = Graph.Stack(name, build);
    const disks = graph.resources.filter(r => r.kind === "disk");
    const rules = graph.resources.filter(r => r.kind === "archive");
    if (disks.length !== 1 || disks[0].path !== "~")
      throw new Error("Room.run requires one home disk.");
    if (rules.length > 1) throw new Error("Use one Downloads rule and onOver for budget archives.");
    const rule = rules[0];
    if (rule) {
      if (rule.to.provider !== "iCloud" || rule.from.roots.length !== 1)
        throw new Error("Live transfers require one source and an iCloud destination.");
      validateRoute(rule.from.roots[0], `iCloud Drive/${rule.to.path}`, rule.from.patterns);
    }
    // The native inventory, rather than the generic folder scanner, checks pins and iCloud state.
    const resources = graph.resources.filter(r => r.kind === "disk" || r.kind === "budget");
    const routes = budgetRoutes(resources.filter(r=>r.kind==="budget"));
    return {
      graph, stack: { name, resources }, routes, reserve, keepFree: bytes(disks[0].keepFree),
      downloads: rule ? {
        from: rule.from.roots[0], files: rule.from.patterns, olderThan: rule.after,
        skip: rule.skip, to: `iCloud Drive/${rule.to.path}`,
      } : undefined,
      patterns: rule?.from.patterns ?? [],
    };
  },
};

export function room(config: Original | Config) {
  const keepFree = config.keepFree ?? "100 GB";
  const legacy = "Video" in config;
  const video = legacy ? config.Video : config.monitor?.Video?.limit;
  const archive = typeof video === "object" ? video.archive : undefined;
  const limit = typeof video === "object" ? video.limit : video;
  const downloads = legacy ? config.downloads : config.whenLow;
  if (downloads) duration(downloads.olderThan);
  if (!legacy && config.whenLow) {
    const { from, to, files } = config.whenLow;
    validateRoute(from, to, files);
  }
  const threshold = archive ? Number(archive.at.slice(0, -1)) : Infinity;
  if (archive && (!/^\d+(\.\d+)?%$/.test(archive.at) || threshold <= 0 || threshold > 100)) {
    throw new Error("Set archive.at to a percentage above 0% and at most 100%.");
  }
  const minDays = archive ? duration(archive.olderThan) / 86_400_000 : Infinity;
  const stack = Graph.Stack("MacBook", function* () {
    const disk = yield* Local.Disk("Internal", { keepFree });
    const monitor = legacy ? {
      Chrome: { path: "~/Library/Application Support/Google/Chrome", limit: config.Chrome },
      Video: { path: "~/Library/Application Support/so.cap.desktop/recordings/*.cap", limit: limit! },
      Agents: { path: "~/.local/share/opencode/worktree/*/*", limit: config.Agents },
    } : config.monitor ?? {};
    for (const [name, rule] of Object.entries(monitor))
      yield* disk.budget(name, rule);
  });
  return {
    stack,
    routes:[],
    reserve,
    keepFree: bytes(keepFree),
    downloads,
    patterns: legacy ? ["*.mov","*.mp4"] : config.whenLow?.files ?? [],
    preview(used: Size, files: readonly Video[]) {
      if (!limit) throw new Error("This sample requires a Video budget.");
      const percent = 100 * bytes(used) / bytes(limit);
      const active = percent >= threshold;
      return {
        used, limit, percent, active, destination: archive?.to,
        rows: files.map(file => ({
          ...file,
          action: active && file.ageDays > minDays && !archive?.skip?.(file) ? "Move" : "Keep",
        })),
      };
    },
  };
}
