#!/bin/sh
# Renders Room without opening a window. Needs ffmpeg.
#   docs/shot.sh demo 9.8 1320 850 out.png     one frame of the example, 9.8 seconds in
#   docs/shot.sh demo all 1320 850 out.mp4     the whole example
#   docs/shot.sh space 0 1320 850 out.png      this Mac (also: moves, rules)
set -eu
room="$(dirname "$0")/../.room-build/room"
raw="-v error -f rawvideo -pix_fmt bgra -s $(($3 * 2))x$(($4 * 2))"
if [ "$2" = all ]; then
  "$room" picture "$1" all "$3" "$4" | ffmpeg $raw -r 60 -i - -vf "scale=$(($3 * 3 / 2 / 2 * 2)):-2:flags=lanczos:out_color_matrix=bt709:out_range=tv" -colorspace bt709 -color_primaries bt709 -color_trc bt709 -an -c:v libx264 -crf 17 -preset slow -pix_fmt yuv420p -movflags +faststart -y "$5"
else
  "$room" picture "$1" "$2" "$3" "$4" | ffmpeg $raw -i - -frames:v 1 -y "$5"
fi
