#!/bin/sh
# Exercise real pointer routing and render the example without opening a window.
set -eu
cd "$(dirname "$0")/.."
base=.room-build/example
node --input-type=module - <<'JS'
import {writeFileSync} from 'node:fs';
import {sample} from './studio.ts';
for(const suffix of ['', '.demo']) writeFileSync('.room-build/example'+suffix,JSON.stringify(sample()));
JS
.room-build/studio "$base" live check
.room-build/studio "$base" live check small
if [ "${1:-}" != "render" ]; then exit 0; fi
.room-build/studio "$base" demo 6 | ffmpeg -v error -f rawvideo -pixel_format bgra -video_size 2640x1700 -i - -frames:v 1 -vf scale=1584:1020 -y docs/room-studio.png
.room-build/studio "$base" demo movie | ffmpeg -v error -f rawvideo -pixel_format bgra -video_size 2640x1700 -framerate 30 -i - -vf scale=1980:1275:flags=lanczos,pad=1980:1276 -an -c:v libx264 -crf 16 -pix_fmt yuv420p -movflags +faststart -y docs/room-studio.mp4
