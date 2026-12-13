# Upstream source

This repository is a fork of [anomalyco/opencode](https://github.com/anomalyco/opencode) (formerly `sst/opencode`).

- Imported commit: `cc663c4e4e8d65447e53b50e79cf297114a674d9`
- Upstream version at import: `2.5.1`
- Import date: 2026-12-13

## What this fork changes

Only what the legacy x86-64 release needs:

1. `packages/cli/vite.node.config.ts` — `OPENCODE_CLI_NAME` can be overridden at build time so the standalone Node
   binary identifies itself as `opencode` instead of `opencode2-node`.
2. `packages/cli/src/services/updater.ts` — the `legacy` channel never checks for or installs official updates, because
   those artifacts are Bun builds that require SSE4.2.
3. `packages/cli/src/commands/handlers/upgrade.ts` — `opencode upgrade` explains that legacy builds are updated from
   this fork's GitHub releases.
4. `script/legacy-x64/` — QEMU-based compatibility test (`smoke.mjs`, `tui-pty.py`).
5. `.github/workflows/legacy-x64.yml` — builds, tests and publishes the release archive and checksums.
6. `packaging/` — install script and Arch Linux PKGBUILD.
7. `LEGACY-X64.md`, this file, and a note in `README.md`.

Everything else is untouched upstream code.

## Syncing with upstream

```bash
git remote add upstream https://github.com/anomalyco/opencode.git   # once
git fetch upstream
git merge upstream/dev
```

After a merge, rebuild and re-run:

```bash
cd packages/cli
NODE_BIN="$(command -v node)" OPENCODE_TARGET=linux-x64 \
OPENCODE_VERSION=<upstream-version>-legacy.1 OPENCODE_CHANNEL=legacy \
OPENCODE_CLI_NAME=opencode bun run build:node --skip-web-ui
cd ../..
QEMU_LD_PREFIX=<baseline-sysroot> node script/legacy-x64/smoke.mjs --tui packages/cli/dist/node/cli-node-linux-x64/bin/opencode2-node
```

If upstream removes or changes the Node target, keep the Node SEA build on the last working revision until the port is
updated.
