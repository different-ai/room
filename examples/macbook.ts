import { tmpdir } from "node:os";
import { Apple, Git, Local, Room } from "../room.ts";

export default Room.Stack("MacBook", function* () {
  const mac = yield* Local.Disk("Internal", { keepFree: "100 GB" });
  const vault = yield* Apple.iCloud("Archive", { folder: "Room" });

  yield* mac.archive("Video exports", {
    from: Local.files(["~/Desktop", "~/Downloads"], ["*.mov", "*.mp4"]),
    after: "30d",
    to: vault,
  });

  yield* mac.budget("Test browsers", {
    from: Git.worktrees("~/openwork-repo", "evals/results/.surfaces/*/*/chrome-profile"),
    limit: "10 GB",
  });

  yield* mac.budget("Local cloud", {
    from: Local.folders(tmpdir(), "openwork-cloud-*"),
    limit: "5 GB",
  });
});
