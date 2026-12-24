#!/bin/sh
set -eu
cd "$(dirname "$0")"
mkdir -p ../.room-build
blood=${BLOOD:-blood}
if [ -x ../.room-build/blood-release/blood ] && [ -z "${BLOOD:-}" ]; then blood=../.room-build/blood-release/blood; fi
"$blood" build studio.main --release -o ../.room-build/studio
