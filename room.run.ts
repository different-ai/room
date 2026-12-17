import { room } from "./policy.ts";

export default room({
  Chrome: "10 GB",
  Video: {
    limit: "50 GB",
    when: usedPct => usedPct >= 80,
    move: file => file.ageDays > 30
               && !file.pinned,
    to: "/Volumes/Studio/Video",
  },
  Agents: "150 GB",
});
