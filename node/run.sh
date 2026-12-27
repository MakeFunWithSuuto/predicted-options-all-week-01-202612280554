#!/usr/bin/env bash
# Keeps the desks trading until the race ends. Detach it: setsid -f node/run.sh
# A second copy exits at once, so it is safe to start again after a reboot.
set -u
here="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$here/../.race"
exec 9>"$here/../.race/lock"
flock -n 9 || { echo "the desks are already running"; exit 0; }
until node "$here/bot.mjs" >>"$here/../.race/desks.log" 2>&1; do sleep 10; done
