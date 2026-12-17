import { room } from "./policy.ts";

export default room({
  Chrome: "10 GB",
  Video: {
    limit: "50 GB",
    archive: {
      at: "80%",
      olderThan: "30d",
      skip: file => file.pinned,
      to: "/Volumes/Studio/Video",
    },
  },
  Agents: "150 GB",
});
