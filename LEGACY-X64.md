# Legacy x86-64 build (Core 2 Duo and other pre-SSE4.2 CPUs)

This fork publishes a Linux x86-64 CLI build of OpenCode that runs on CPUs older than the ones the official binaries
support. It is the same OpenCode code base, built as a Node.js single executable application (SEA) instead of a Bun
binary.

## Why a separate build is needed

The official CLI is compiled with Bun. Bun ships two x86-64 runtimes:

| Runtime                      | Minimum CPU features                              |
| ---------------------------- | ------------------------------------------------- |
| `bun-linux-x64` (default)    | AVX2                                              |
| `bun-linux-x64-baseline`     | SSE4.2, POPCNT, CMPXCHG16B (x86-64-v2)            |

An Intel Core 2 Duo T5600 (Merom) supports SSE2, SSE3 and SSSE3, but **not SSE4.2**. Both official runtimes therefore
terminate with `Illegal instruction` before printing anything.

The Node.js 26 x86-64 runtime is built for the baseline x86-64 ISA (SSE2) and works on Merom. This fork builds the
`opencode2-node` target that already exists upstream (`packages/cli/script/build-node.ts`), renames the executable to
`opencode`, and tests it under `qemu-x86_64 -cpu core2duo`.

## Supported hardware

- Linux x86-64 (glibc), including Intel Core 2 Duo / Core 2 Quad and later.
- Tested against an emulated Core 2 Duo (Merom: SSE2/SSE3/SSSE3, no SSE4.1/SSE4.2/AVX) with an Arch Linux glibc
  sysroot.
- A modern x86-64 CPU also runs it; it simply uses the slower, more conservative code paths.

## Install

### Release archive

```bash
# downloads the latest release and installs to ~/.local/bin
curl -fsSL https://raw.githubusercontent.com/Natsu202013/opencode-legacy/main/packaging/install.sh | sh
```

Or manually:

```bash
curl -LO https://github.com/Natsu202013/opencode-legacy/releases/latest/download/opencode-legacy-x64-linux-x86_64.tar.gz
tar -xzf opencode-legacy-x64-linux-x86_64.tar.gz
install -Dm755 opencode ~/.local/bin/opencode
```

### Arch Linux (PKGBUILD)

```bash
git clone https://github.com/Natsu202013/opencode-legacy.git
cd REPO/packaging/arch
makepkg -si
```

The package is named `opencode-legacy-bin`, provides `opencode`, and conflicts with the official `opencode` packages so
the two do not fight over `/usr/bin/opencode`.

## Build from source

Requirements: Bun 1.4.4, Node.js 26.4.0, Git, and a Linux x86-64 host.

```bash
git clone https://github.com/Natsu202013/opencode-legacy.git
cd REPO
bun install

cd packages/cli
NODE_BIN="$(command -v node)" \
OPENCODE_TARGET=linux-x64 \
OPENCODE_VERSION=2.5.1-legacy.1 \
OPENCODE_CHANNEL=legacy \
OPENCODE_CLI_NAME=opencode \
bun run build:node --skip-web-ui

# dist/node/cli-node-linux-x64/bin/opencode2-node is the self-contained binary
install -Dm755 dist/node/cli-node-linux-x64/bin/opencode2-node /usr/local/bin/opencode
```

`--skip-web-ui` produces a headless build: the terminal UI and the HTTP API are included, the browser UI served by
`opencode serve` is not. The upstream web UI is a Rust/Wasm build and is unnecessary for CLI use.

## Verify on a Core 2 Duo (or any machine, using QEMU)

```bash
# Arch: sudo pacman -S qemu-user
# Debian/Ubuntu: sudo apt install qemu-user

node script/legacy-x64/smoke.mjs --tui ./opencode
```

The script emulates `-cpu core2duo`, checks `--version` / `--help`, drives a scripted agent loop that calls the `write`
and `shell` tools, and boots the TUI through a real pty. It exits non-zero on any `SIGILL`.

If the host glibc is built for a newer microarchitecture (for example CachyOS x86-64-v3 packages), point QEMU at a
baseline sysroot so the test measures the binary and not the host libc:

```bash
QEMU_LD_PREFIX=/path/to/arch-sysroot node script/legacy-x64/smoke.mjs --tui ./opencode
```

### What the release pipeline checks

`.github/workflows/legacy-x64.yml` runs the same smoke test on an Ubuntu runner under `qemu-x86_64 -cpu core2duo`
before creating the GitHub release, then uploads the archive plus `SHA256SUMS`.

## Behaviour differences from the official build

- **No self-update.** The upstream updater points at official Bun releases, which would crash on this hardware. The
  legacy channel disables update checks and `opencode upgrade` explains that the binary must be replaced from this
  fork's releases. Install newer releases with the script or your package manager.
- **No embedded browser UI** in the published artifacts (headless build). The TUI, agent, tools, LSP/MCP clients and
  HTTP API are unchanged.
- **Separate service/DB name.** The build uses channel `legacy`, so it stores `opencode-legacy.db` and registers a
  `service-legacy.json`. It can coexist with an official OpenCode install without sharing a background service.
- **Plugins resolve without `import.meta.resolve`.** Node single executable applications do not expose
  `import.meta.resolve`, so the runtime resolves plugin entrypoints through `createRequire` with import conditions.
  Local directories and npm packages with `exports` maps load the same way they do in the Bun build.
- **Some upstream features that depend on Bun-only APIs may be unavailable.** The Node target is maintained upstream;
  this fork only changes the build selection and packaging.

## Upstream

Source: [anomalyco/opencode](https://github.com/anomalyco/opencode), imported at commit
`cc663c4e4e8d65447e53b50e79cf297114a674d9` (v2.5.1). See [`UPSTREAM.md`](./UPSTREAM.md).

License: MIT, same as upstream.
