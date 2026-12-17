import { bytes, Local, Room } from "./room.ts";

type Size = Parameters<typeof bytes>[0];
type Video = { name: string; ageDays: number; pinned: boolean };
type Rule = {
  limit: Size;
  when: (usedPct: number) => boolean;
  move: (file: Readonly<Video>) => boolean;
  to: string;
};

export function room(config: { Chrome: Size; Video: Size | Rule; Agents: Size }) {
  const rule = typeof config.Video === "string" ? undefined : config.Video;
  const limit = typeof config.Video === "string" ? config.Video : config.Video.limit;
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
      const active = rule?.when(percent) ?? false;
      return {
        used, limit, percent, active, destination: rule?.to,
        rows: files.map(file => ({
          ...file,
          action: rule && active && rule.move(file) ? "Move" : "Keep",
        })),
      };
    },
  };
}
