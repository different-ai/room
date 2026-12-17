import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Room, Local, Apple } from "./room.ts";
import { plan } from "./plan.ts";
import policy from "./room.run.ts";
import simple from "./simple.ts";
import { room } from "./policy.ts";

test("only unpinned videos older than 30 days qualify at or above 80%", () => {
  const files = [
    { name: "old.mov", ageDays: 31, pinned: false },
    { name: "boundary.mov", ageDays: 30, pinned: false },
    { name: "pinned.mov", ageDays: 60, pinned: true },
  ];
  assert.ok(simple.preview("50 GB", files).rows.every(row => row.action === "Keep"));
  assert.ok(policy.preview("39.999 GB", files).rows.every(row => row.action === "Keep"));
  for (const used of ["40 GB", "45 GB"] as const) {
    const preview = policy.preview(used, files);
    assert.equal(preview.destination, "/Volumes/Studio/Video");
    assert.deepEqual(preview.rows.filter(row => row.action === "Move").map(row => row.name), ["old.mov"]);
  }
});

test("a custom archive can select whole folders and use a different destination", () => {
  const build = (at: `${number}%`) => room({
    Chrome: "10 GB", Agents: "150 GB",
    Video: {
      limit: "50 GB",
      archive: {
        at, olderThan: "12h", to: "/Volumes/Vault",
        skip: item => item.kind !== "folder" || item.pinned,
      },
    },
  });
  assert.throws(() => build("101%"), /archive.at/);
  assert.throws(() => build("0%"), /archive.at/);
  const preview = build("60%").preview("30 GB", [
    { name: "Day 1", kind: "folder", ageDays: 1, pinned: false },
    { name: "Day 2", kind: "folder", ageDays: 0.5, pinned: false },
    { name: "Day 3", kind: "folder", ageDays: 1, pinned: true },
    { name: "edit.mov", kind: "file", ageDays: 1, pinned: false },
  ]);
  assert.equal(preview.destination, "/Volumes/Vault");
  assert.deepEqual(preview.rows.map(row => row.action), ["Move", "Keep", "Keep", "Keep"]);
});

test("a mounted destination can replace iCloud without changing the source or touching files", t => {
  const root = mkdtempSync(join(tmpdir(), "room-preview-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const movie = join(root, "film.MOV");
  writeFileSync(movie, "example");
  writeFileSync(join(root, "notes.txt"), "not a movie");
  symlinkSync(movie, join(root, "alias.mov"));
  const stack = (cloud: boolean) => Room.Stack("Demo", function* () {
    const disk = yield* Local.Disk("Home", { path: root, keepFree: "1 GB" });
    const vault = cloud ? yield* Apple.iCloud("Cloud", { folder: "Room" })
      : yield* Local.Folder("USB", { path: join(root, "archive") });
    yield* disk.archive("Clips", { from: Local.files([root], ["*.mov"]), after: "30d", to: vault });
  });
  assert.equal(plan(stack(true)).rows[2].items?.length, 0);
  const later = Date.now() + 31 * 86_400_000;
  const [cloud, usb] = [true, false].map(v => plan(stack(v), later).rows[2]);
  assert.deepEqual(cloud.items?.map(f => f.path), [realpathSync(movie)]);
  assert.deepEqual(cloud.items, usb.items);
  assert.equal(cloud.to, "Cloud");
  assert.equal(usb.to, "USB");
  assert.equal(readFileSync(movie, "utf8"), "example");
});

test("a budget measures only its own folders and duplicate allocations fail closed", t => {
  const root = mkdtempSync(join(tmpdir(), "room-budget-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "run-1"));
  writeFileSync(join(root, "run-1", "output"), "test");
  symlinkSync(root, join(root, "run-2"));
  function config(overlap: boolean) {
    return Room.Stack("Demo", function* () {
      const disk = yield* Local.Disk("Home", { path: root, keepFree: "1 GB" });
      const from = Local.folders(root, "run-*");
      yield* disk.budget("Builds", { from, limit: "1 MB" });
      if (overlap) yield* disk.budget("Scratch", { from, limit: "1 GB" });
    });
  }
  assert.equal(plan(config(false)).rows[1].items?.length, 1);
  assert.throws(() => plan(config(true)), /Overlapping/);
  assert.throws(() => Local.folders(root, "../*"), /bounded/);
});
