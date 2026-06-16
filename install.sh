#!/usr/bin/env bash

set -euo pipefail

REPO_OWNER="${REPO_OWNER:-mrmoe28}"
REPO_NAME="${REPO_NAME:-browser-autonomous}"
REPO_BRANCH="${REPO_BRANCH:-main}"
REPO_URL="https://github.com/${REPO_OWNER}/${REPO_NAME}"
ARCHIVE_URL="https://codeload.github.com/${REPO_OWNER}/${REPO_NAME}/tar.gz/refs/heads/${REPO_BRANCH}"

INSTALL_PI=0
INSTALL_HERMES=0
INSTALL_DESKTOP=1

log() {
  printf '[browser-autonomous] %s\n' "$*"
}

die() {
  printf '[browser-autonomous] ERROR: %s\n' "$*" >&2
  exit 1
}

usage() {
  cat <<'EOF'
Usage: install.sh [--pi] [--hermes] [--all] [--no-desktop]

  --pi         Install the Pi browser automation package
  --hermes     Point Hermes at the same live Chrome CDP endpoint
  --all        Equivalent to --pi --hermes
  --no-desktop Skip Chrome desktop-launcher overrides

If no target flags are passed, --pi is assumed.
EOF
}

for arg in "$@"; do
  case "$arg" in
    --pi) INSTALL_PI=1 ;;
    --hermes) INSTALL_HERMES=1 ;;
    --all) INSTALL_PI=1; INSTALL_HERMES=1 ;;
    --no-desktop) INSTALL_DESKTOP=0 ;;
    -h|--help) usage; exit 0 ;;
    *) die "Unknown argument: $arg" ;;
  esac
done

if [[ "$INSTALL_PI" -eq 0 && "$INSTALL_HERMES" -eq 0 ]]; then
  INSTALL_PI=1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$SCRIPT_DIR"
if [[ ! -f "$REPO_ROOT/pi/extensions/browser-tools.ts" || ! -f "$REPO_ROOT/browser-task-learner/server.mjs" ]]; then
  TMP_DIR="$(mktemp -d)"
  trap 'rm -rf "$TMP_DIR"' EXIT
  log "Downloading ${REPO_URL} (${REPO_BRANCH})"
  curl -fsSL "$ARCHIVE_URL" | tar -xz -C "$TMP_DIR"
  REPO_ROOT="$TMP_DIR/${REPO_NAME}-${REPO_BRANCH}"
fi

mkdir -p "$HOME/.local/bin" "$HOME/.local/share/applications" "$HOME/.pi"

install_pi() {
  log "Installing Pi browser automation assets"
  mkdir -p "$HOME/.pi/agent/extensions" "$HOME/.pi/browser-sidebar-extension" "$HOME/.pi/browser-task-learner"
  cp "$REPO_ROOT/pi/extensions/browser-tools.ts" "$HOME/.pi/agent/extensions/browser-tools.ts"
  cp "$REPO_ROOT/browser-task-learner/server.mjs" "$HOME/.pi/browser-task-learner/server.mjs"
  cp "$REPO_ROOT/chrome-extension/"* "$HOME/.pi/browser-sidebar-extension/"
  cp "$REPO_ROOT/bin/pi-browser-use-live-chrome" "$HOME/.local/bin/pi-browser-use-live-chrome"
  cp "$REPO_ROOT/bin/pi-browser-takeover" "$HOME/.local/bin/pi-browser-takeover"
  cp "$REPO_ROOT/bin/pi-browser-return" "$HOME/.local/bin/pi-browser-return"
  chmod +x \
    "$HOME/.local/bin/pi-browser-use-live-chrome" \
    "$HOME/.local/bin/pi-browser-takeover" \
    "$HOME/.local/bin/pi-browser-return"

  cat > "$HOME/.local/share/applications/google-chrome.desktop" <<EOF
[Desktop Entry]
Version=1.0
Name=Google Chrome
GenericName=Web Browser
Comment=Access the Internet
Exec=$HOME/.local/bin/pi-browser-use-live-chrome %U
StartupNotify=true
Terminal=false
Icon=google-chrome
Type=Application
Categories=Network;WebBrowser;
MimeType=application/pdf;application/rdf+xml;application/rss+xml;application/xhtml+xml;application/xhtml_xml;application/xml;image/gif;image/jpeg;image/png;image/webp;text/html;text/xml;x-scheme-handler/http;x-scheme-handler/https;x-scheme-handler/google-chrome;
Actions=new-window;new-private-window;

[Desktop Action new-window]
Name=New Window
Exec=$HOME/.local/bin/pi-browser-use-live-chrome

[Desktop Action new-private-window]
Name=New Incognito Window
Exec=$HOME/.local/bin/pi-browser-use-live-chrome --incognito
EOF
  cp "$HOME/.local/share/applications/google-chrome.desktop" "$HOME/.local/share/applications/com.google.Chrome.desktop"

  if [[ "$INSTALL_DESKTOP" -eq 1 ]]; then
    command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$HOME/.local/share/applications" || true
    command -v gio >/dev/null 2>&1 && gio mime x-scheme-handler/http google-chrome.desktop >/dev/null 2>&1 || true
    command -v gio >/dev/null 2>&1 && gio mime x-scheme-handler/https google-chrome.desktop >/dev/null 2>&1 || true
  fi
}

install_hermes() {
  local cfg="$HOME/.hermes/config.yaml"
  [[ -f "$cfg" ]] || die "Hermes config not found at $cfg"
  log "Updating Hermes browser.cdp_url"
  cp "$cfg" "$cfg.bak.$(date +%s)"
  python3 - "$cfg" <<'PY'
import sys
from pathlib import Path

cfg = Path(sys.argv[1])
lines = cfg.read_text().splitlines()
out = []
in_browser = False
browser_indent = None
cdp_written = False

for i, line in enumerate(lines):
    stripped = line.strip()
    indent = len(line) - len(line.lstrip(' '))
    if stripped == "browser:":
        in_browser = True
        browser_indent = indent
        out.append(line)
        continue
    if in_browser and indent <= browser_indent and stripped and not stripped.startswith("#"):
        if not cdp_written:
            out.append("  cdp_url: 'http://127.0.0.1:9222'")
            cdp_written = True
        in_browser = False
    if in_browser and stripped.startswith("cdp_url:"):
        out.append("  cdp_url: 'http://127.0.0.1:9222'")
        cdp_written = True
        continue
    out.append(line)

if in_browser and not cdp_written:
    out.append("  cdp_url: 'http://127.0.0.1:9222'")
    cdp_written = True

if not any(line.strip() == "browser:" for line in out):
    out.append("browser:")
    out.append("  cdp_url: 'http://127.0.0.1:9222'")

cfg.write_text("\n".join(out) + "\n")
PY
}

if [[ "$INSTALL_PI" -eq 1 ]]; then
  install_pi
fi

if [[ "$INSTALL_HERMES" -eq 1 ]]; then
  install_hermes
fi

log "Done"
if [[ "$INSTALL_PI" -eq 1 ]]; then
  log "Start Chrome normally from the app menu, or run: pi-browser-use-live-chrome"
fi
if [[ "$INSTALL_HERMES" -eq 1 ]]; then
  log "Hermes now points at http://127.0.0.1:9222 for live Chrome CDP"
fi
