#!/bin/sh
# Builds Room into .room-build/room. Needs Blood 0.0.22 and Xcode Command Line Tools.
set -eu
cd "$(dirname "$0")"
mkdir -p .room-build
"${BLOOD:-blood}" pkg fetch
"${BLOOD:-blood}" build room.main --release -o .room-build/room
