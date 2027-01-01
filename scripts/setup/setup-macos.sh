#!/usr/bin/env sh
# CoopLand Self-Setup Check (macOS · read-only)
# Does NOT install software, run sudo, download remote scripts, or read credentials/Keychain.
# macOS only checks DeepSeek Harness (dsh) and Antigravity (agy) plus Finder/Dock PATH.

set -eu

TARGET="all"
VERIFY_ACP="0"

while [ "$#" -gt 0 ]; do
    case "$1" in
        --target)
            shift
            TARGET="${1:-all}"
            ;;
        --verify-acp)
            VERIFY_ACP="1"
            ;;
        --help|-h)
            cat <<'EOF'
Usage: sh scripts/setup/setup-macos.sh [--target all|dsh|agy] [--verify-acp]

Read-only check for DeepSeek Harness (dsh) and Antigravity (agy) on macOS.
Also checks Terminal PATH vs Finder/Dock PATH visibility.
Never installs software, uses sudo, or reads credentials.
EOF
            exit 0
            ;;
        *)
            echo "Unknown option: $1" >&2
            exit 2
            ;;
    esac
    shift
done

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)

is_finder_visible() {
    case "$1" in
        /usr/bin/*|/bin/*|/usr/sbin/*|/sbin/*|"$HOME/.local/bin/"*|/opt/homebrew/bin/*|/usr/local/bin/*|"$HOME/.npm-global/bin/"*|"$HOME/.volta/bin/"*|"$HOME/.bun/bin/"*)
            return 0
            ;;
        *)
            return 1
            ;;
    esac
}

find_bin() {
    BIN_NAME="$1"
    FOUND=$(command -v "$BIN_NAME" 2>/dev/null || true)
    if [ -n "$FOUND" ] && [ -x "$FOUND" ]; then
        printf '%s' "$FOUND"
        return 0
    fi
    for DIR in "$HOME/.local/bin" /opt/homebrew/bin /usr/local/bin "$HOME/.npm-global/bin" "$HOME/.volta/bin" "$HOME/.bun/bin"; do
        if [ -x "$DIR/$BIN_NAME" ]; then
            printf '%s' "$DIR/$BIN_NAME"
            return 0
        fi
    done
    return 1
}

echo "CoopLand Self-Setup Check (macOS · read-only)"
echo "Does not install software, run sudo, or read credentials/Keychain."
echo "Note: Apps opened from Finder/Dock start with minimal PATH (/usr/bin:/bin:/usr/sbin:/sbin)."
echo "CoopLand reads your login shell PATH once at startup and also checks ~/.local/bin, /opt/homebrew/bin, /usr/local/bin, ~/.npm-global/bin, ~/.volta/bin, ~/.bun/bin."
echo "-------------------------------------------------------------------"

if [ "$TARGET" = "all" ] || [ "$TARGET" = "dsh" ]; then
    NODE_BIN=$(find_bin node || true)
    if [ -n "$NODE_BIN" ]; then
        NODE_VER=$("$NODE_BIN" --version 2>/dev/null || echo "unknown")
        echo "[DeepSeek Harness · Node.js] found: $NODE_BIN ($NODE_VER) · requires >= 24.9.0"
        if ! is_finder_visible "$NODE_BIN"; then
            echo "  [Finder/Dock PATH] $NODE_BIN is outside standard folders (e.g. nvm/fnm). Ensure your login shell (~/.zprofile) exports it and restart CoopLand."
        fi
    else
        echo "[DeepSeek Harness · Node.js] missing (requires >= 24.9.0). Download: https://nodejs.org/en/download"
    fi

    DSH_BIN=$(find_bin dsh || true)
    if [ -n "$DSH_BIN" ]; then
        DSH_VER=$("$DSH_BIN" --version 2>/dev/null || echo "unknown")
        echo "[DeepSeek Harness · dsh] found: $DSH_BIN ($DSH_VER)"
        if ! is_finder_visible "$DSH_BIN"; then
            echo "  [Finder/Dock PATH] $DSH_BIN is outside standard folders. Add its directory to login shell PATH and restart CoopLand, or paste the full path in Island Settings."
        fi
    else
        echo "[DeepSeek Harness · dsh] missing. Install manually: npm install -g @deepseek-ai/dsh"
    fi
    echo "  Login / API key: dsh web  (Settings -> Models; not checked by this script)"
    echo "  ACP handshake (stdio): node \"$SCRIPT_DIR/verify-acp.mjs\" --target dsh"
    echo "  Note: running \`dsh --profile acp\` directly waits silently on stdin; this is normal, not a hang."
    echo "  First live connection: not verified until you send a message in CoopLand."

    if [ "$VERIFY_ACP" = "1" ] && [ -n "$NODE_BIN" ] && [ -f "$SCRIPT_DIR/verify-acp.mjs" ]; then
        "$NODE_BIN" "$SCRIPT_DIR/verify-acp.mjs" --target dsh || true
    fi
fi

if [ "$TARGET" = "all" ] || [ "$TARGET" = "agy" ]; then
    AGY_BIN=$(find_bin agy || true)
    if [ -n "$AGY_BIN" ]; then
        AGY_VER=$(AGY_CLI_DISABLE_AUTO_UPDATE=true "$AGY_BIN" --version 2>/dev/null || echo "unknown")
        echo "[Antigravity · agy] found: $AGY_BIN ($AGY_VER) · min 1.5.1, recommended >= 1.5.16"
        if ! is_finder_visible "$AGY_BIN"; then
            echo "  [Finder/Dock PATH] $AGY_BIN is outside standard folders. Add its directory to login shell PATH and restart CoopLand, or paste the full path in Island Settings."
        fi
    else
        echo "[Antigravity · agy] missing. Official install: curl -fsSL https://antigravity.google/cli/install.sh | bash"
    fi
    echo "  Update: agy update"
    echo "  Sign in: agy  (or agy acp --login; credentials are not checked by this script)"
    echo "  ACP handshake (stdio): node \"$SCRIPT_DIR/verify-acp.mjs\" --target agy"
    echo "  Note: running \`agy acp\` directly waits silently on stdin; this is normal, not a hang."
    echo "  First live connection: not verified until you send a message in CoopLand."

    NODE_BIN=$(find_bin node || true)
    if [ "$VERIFY_ACP" = "1" ] && [ -n "$NODE_BIN" ] && [ -f "$SCRIPT_DIR/verify-acp.mjs" ]; then
        "$NODE_BIN" "$SCRIPT_DIR/verify-acp.mjs" --target antigravity || true
    fi
fi
