#!/usr/bin/env bash
# Open an app in the nested shell started by scripts/devkit.sh. It joins that
# shell's session bus, so single-instance apps (ptyxis, nautilus) open their
# window there instead of handing off to the running session.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
SANDBOX="$ROOT/.nested"
[ -f "$SANDBOX/bus" ] || { echo "No nested shell running; start it with make devkit" >&2; exit 1; }
[ $# -ge 1 ] || { echo "usage: $0 <command> [args...]" >&2; exit 2; }

env -u DISPLAY \
    DBUS_SESSION_BUS_ADDRESS="$(cat "$SANDBOX/bus")" \
    WAYLAND_DISPLAY="${DEVKIT_WAYLAND_DISPLAY:-wayland-forge}" \
    GDK_BACKEND=wayland QT_QPA_PLATFORM=wayland \
    XDG_DATA_HOME="$SANDBOX/data" XDG_CONFIG_HOME="$SANDBOX/config" \
    XDG_CACHE_HOME="$SANDBOX/cache" XDG_STATE_HOME="$SANDBOX/state" \
    setsid "$@" >>"$SANDBOX/apps.log" 2>&1 < /dev/null &
echo "started $1 (pid $!)"
