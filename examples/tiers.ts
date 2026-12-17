import { folder } from "../tiers.ts";

// Run from the Room directory: node examples/tiers.ts ~/Movies "50 GB"
// Add --watch to keep checking in this terminal. These actions only print.
const [path, limit, mode] = process.argv.slice(2);
if (!path || !limit || (mode && mode !== "--watch"))
  throw new Error('Usage: node examples/tiers.ts <folder> "50 GB" [--watch]');

const videos = folder({
  path,
  limit: limit as Parameters<typeof folder>[0]["limit"],
  tiers: [
    {
      at: "80%",
      run: ({ path, percent }) => console.warn(`${path} is ${percent.toFixed(1)}% full.`),
    },
    {
      at: "95%",
      repeatEveryMs: 15 * 60_000,
      run: async ({ path, used, limit }) => {
        // Replace this callback with your own action, e.g. archive one old export.
        const excess = Math.ceil((used - limit * 0.8) / 1e6);
        console.warn(`${path}: move about ${excess} MB to get back to 80%.`);
      },
    },
  ],
});

if (mode === "--watch") await videos.watch();
else console.log(await videos.check());
