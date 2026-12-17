import { Apple, Local, Room } from "./policy.ts";

export default Room.run("MacBook", function* () {
  const mac = yield* Local.Disk("Internal", { keepFree: "100 GB" });
  const backup = yield* Apple.iCloud("Backup", { folder: "Room/Downloads" });

  yield* mac.archive("Old videos", {
    from: Local.files(["~/Downloads"], ["*.mov", "*.mp4"]),
    to: backup,
    after: "30d",
    skip: file => file.pinned,
  });

  yield* mac.budget("Chrome", {
    path: "~/Library/Application Support/Google/Chrome",
    limit: "10 GB",
  });

  yield* mac.budget("Video", {
    path: "~/Library/Application Support/so.cap.desktop/recordings/*.cap",
    limit: "50 GB",
  });

  yield* mac.budget("Agents", {
    path: "~/.local/share/opencode/worktree/*/*",
    limit: "150 GB",
  });
});
