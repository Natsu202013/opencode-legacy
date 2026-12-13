#!/bin/sh
# Installs the legacy x86-64 OpenCode CLI (Node SEA build, works on Core 2 Duo and other pre-SSE4.2 CPUs).
#
#   curl -fsSL https://raw.githubusercontent.com/Natsu202013/opencode-legacy/main/packaging/install.sh | sh
#
# Environment:
#   OPENCODE_LEGACY_REPO      owner/repo (default: Natsu202013/opencode-legacy)
#   OPENCODE_LEGACY_VERSION   release version without the leading "v" (default: latest)
#   OPENCODE_LEGACY_BASE_URL  override the release base URL (default: https://github.com/$REPO/releases)
#   OPENCODE_INSTALL_DIR      install directory (default: $HOME/.local/bin, or /usr/local/bin as root)

set -eu

REPO="${OPENCODE_LEGACY_REPO:-Natsu202013/opencode-legacy}"
VERSION="${OPENCODE_LEGACY_VERSION:-latest}"

if [ "$(id -u)" -eq 0 ]; then
  DEFAULT_DIR=/usr/local/bin
else
  DEFAULT_DIR="$HOME/.local/bin"
fi
INSTALL_DIR="${OPENCODE_INSTALL_DIR:-$DEFAULT_DIR}"

case "$(uname -s)" in
  Linux) ;;
  *)
    echo "This build supports Linux only." >&2
    exit 1
    ;;
esac

case "$(uname -m)" in
  x86_64 | amd64) ;;
  *)
    echo "This build supports x86-64 only." >&2
    exit 1
    ;;
esac

BASE_URL="${OPENCODE_LEGACY_BASE_URL:-https://github.com/$REPO/releases}"
if [ "$VERSION" = "latest" ]; then
  DOWNLOAD_URL="$BASE_URL/latest/download/opencode-legacy-x64-linux-x86_64.tar.gz"
  CHECKSUM_URL="$BASE_URL/latest/download/SHA256SUMS"
else
  DOWNLOAD_URL="$BASE_URL/download/v$VERSION/opencode-legacy-x64-linux-x86_64.tar.gz"
  CHECKSUM_URL="$BASE_URL/download/v$VERSION/SHA256SUMS"
fi

TMPDIR="$(mktemp -d "${TMPDIR:-/tmp}/opencode-legacy.XXXXXX")"
trap 'rm -rf "$TMPDIR"' EXIT INT TERM

echo "Downloading $DOWNLOAD_URL"
curl -fsSL "$DOWNLOAD_URL" -o "$TMPDIR/opencode.tar.gz"
curl -fsSL "$CHECKSUM_URL" -o "$TMPDIR/SHA256SUMS"

EXPECTED="$(grep 'opencode-legacy-x64-linux-x86_64.tar.gz' "$TMPDIR/SHA256SUMS" | awk '{print $1}' | head -n1)"
if [ -z "$EXPECTED" ]; then
  echo "Could not find the archive checksum in SHA256SUMS." >&2
  exit 1
fi
ACTUAL="$(sha256sum "$TMPDIR/opencode.tar.gz" | awk '{print $1}')"
if [ "$EXPECTED" != "$ACTUAL" ]; then
  echo "Checksum mismatch: expected $EXPECTED, got $ACTUAL" >&2
  exit 1
fi

tar -xzf "$TMPDIR/opencode.tar.gz" -C "$TMPDIR"
mkdir -p "$INSTALL_DIR"
install -m 755 "$TMPDIR/opencode" "$INSTALL_DIR/opencode"

echo "Installed $INSTALL_DIR/opencode"
"$INSTALL_DIR/opencode" --version
case ":$PATH:" in
  *":$INSTALL_DIR:"*) ;;
  *)
    echo
    echo "Add $INSTALL_DIR to PATH to run 'opencode' from your shell."
    ;;
esac
