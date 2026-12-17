import { bytes, duration, Local, Room } from "./room.ts";

type Size = Parameters<typeof bytes>[0];
type Video = { name: string; ageDays: number; pinned: boolean; kind?: "file" | "folder" };
type Archive = {
  at: `${number}%`;
  olderThan: Parameters<typeof duration>[0];
  skip?: (file: Readonly<Video>) => boolean;
  to: string;
};
type VideoBudget = Size | { limit: Size; archive: Archive };

export function room(config: { Chrome: Size; Video: VideoBudget; Agents: Size }) {
  const { limit, archive } = typeof config.Video === "string"
    ? { limit: config.Video, archive: undefined } : config.Video;
  const threshold = archive ? Number(archive.at.slice(0, -1)) : Infinity;
  if (archive && (!/^\d+(\.\d+)?%$/.test(archive.at) || threshold <= 0 || threshold > 100)) {
    throw new Error("Set archive.at to a percentage above 0% and at most 100%.");
  }
  const minDays = archive ? duration(archive.olderThan) / 86_400_000 : Infinity;
  const stack = Room.Stack("MacBook", function* () {
    const disk = yield* Local.Disk("Internal", { keepFree: "100 GB" });
    const apps = "~/Library/Application Support";
    yield* disk.budget("Chrome", {
      from: Local.folders(`${apps}/Google`, "Chrome"),
      limit: config.Chrome,
    });
    yield* disk.budget("Video", {
      from: Local.folders(`${apps}/so.cap.desktop`, "recordings/*.cap"),
      limit,
    });
    yield* disk.budget("Agents", {
      from: Local.folders("~/.local/share/opencode/worktree", "*/*"),
      limit: config.Agents,
    });
  });
  return {
    stack,
    preview(used: Size, files: readonly Video[]) {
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
