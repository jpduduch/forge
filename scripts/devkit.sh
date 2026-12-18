#!/usr/bin/env bash
# Run the build in temp/ inside a nested GNOME Shell (mutter-devkit, GNOME 49+).
# The nested shell gets its own XDG dirs, so its dconf database, ~/.config/forge
# and extensions dir live under .nested/ and the running session is untouched.
# The user's Forge, Burn My Windows and Dash to Dock settings are copied in.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
UUID=$(python3 -c "import json;print(json.load(open('$ROOT/metadata.json'))['uuid'])")
SANDBOX="$ROOT/.nested"
DISPLAY_NAME=${DEVKIT_WAYLAND_DISPLAY:-wayland-forge}
HOST_EXT_DIR="$HOME/.local/share/gnome-shell/extensions"
COMPANIONS=(${DEVKIT_COMPANIONS:-burn-my-windows@schneegans.github.com dash-to-dock@micxgx.gmail.com})

[ -d "$ROOT/temp" ] || { echo "No build in temp/; run make build first" >&2; exit 1; }

mkdir -p "$SANDBOX"/{data,config,cache,state}
EXT_DIR="$SANDBOX/data/gnome-shell/extensions"
rm -rf "$EXT_DIR"
mkdir -p "$EXT_DIR"
cp -r "$ROOT/temp" "$EXT_DIR/$UUID"

enabled="'$UUID'"
for c in "${COMPANIONS[@]}"; do
    if [ -d "$HOST_EXT_DIR/$c" ]; then
        ln -s "$HOST_EXT_DIR/$c" "$EXT_DIR/$c"
        enabled+=", '$c'"
    fi
done

# Snapshot the user's settings (read-only on the host side).
dconf dump /org/gnome/shell/extensions/ > "$SANDBOX/host-extensions.dconf" || true
if [ -d "$HOME/.config/forge" ] && [ ! -e "$SANDBOX/config/forge" ]; then
    cp -r "$HOME/.config/forge" "$SANDBOX/config/forge"
fi

export XDG_DATA_HOME="$SANDBOX/data"
export XDG_CONFIG_HOME="$SANDBOX/config"
export XDG_CACHE_HOME="$SANDBOX/cache"
export XDG_STATE_HOME="$SANDBOX/state"
# DEVKIT_UNSAFE=1 allows Shell.Eval and screenshots on the nested shell's private
# bus, for scripted checks; the running session is not affected.
DEVKIT_FLAGS=""
[ "${DEVKIT_UNSAFE:-0}" = 1 ] && DEVKIT_FLAGS="--unsafe-mode"
export DEVKIT_FLAGS
export DEVKIT_ENABLED="[$enabled]" DEVKIT_SANDBOX="$SANDBOX" DEVKIT_DISPLAY="$DISPLAY_NAME"
unset DISPLAY

echo "Sandbox: $SANDBOX  (log: $SANDBOX/shell.log)"
echo "Enabled in nested shell: $DEVKIT_ENABLED"
echo "Open apps with: make devkit-open CMD=<app>"

exec dbus-run-session -- bash -c '
    set -e
    echo "$DBUS_SESSION_BUS_ADDRESS" > "$DEVKIT_SANDBOX/bus"
    dconf load /org/gnome/shell/extensions/ < "$DEVKIT_SANDBOX/host-extensions.dconf" || true
    gsettings set org.gnome.shell disable-user-extensions false
    gsettings set org.gnome.shell enabled-extensions "$DEVKIT_ENABLED"
    trap "rm -f \"$DEVKIT_SANDBOX/bus\"" EXIT
    gnome-shell --devkit $DEVKIT_FLAGS --wayland --wayland-display="$DEVKIT_DISPLAY" 2>&1 | tee "$DEVKIT_SANDBOX/shell.log"
'
