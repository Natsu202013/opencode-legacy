#!/usr/bin/env node
// Verifies that a compiled OpenCode CLI still runs on a legacy x86-64 CPU.
//
// The official binaries are Bun builds, and even Bun's "baseline" runtime requires SSE4.2. A Core 2 Duo (Merom) tops
// out at SSSE3, so those builds die with SIGILL. The fork's release artifact is the Node SEA build instead; this script
// drives it under `qemu-x86_64 -cpu core2duo` and exercises the agent loop end to end.
//
// Usage:
//   node script/legacy-x64/smoke.mjs [--tui] <path-to-binary>
//
// Environment:
//   QEMU          qemu-x86_64 executable (default: qemu-x86_64)
//   QEMU_CPU      emulated CPU (default: core2duo)
//   QEMU_LD_PREFIX optional sysroot for hosts whose glibc is built for a newer CPU (e.g. CachyOS x86-64-v3)

import { spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"

const args = process.argv.slice(2)
const tui = args.includes("--tui")
const binary = args.find((arg) => !arg.startsWith("--"))
if (!binary) {
  console.error("usage: node script/legacy-x64/smoke.mjs [--tui] <path-to-binary>")
  process.exit(2)
}
const absoluteBinary = path.resolve(binary)
if (!fs.existsSync(absoluteBinary)) {
  console.error(`binary not found: ${absoluteBinary}`)
  process.exit(2)
}

const qemu = process.env.QEMU ?? "qemu-x86_64"
const cpu = process.env.QEMU_CPU ?? "core2duo"
const qemuPrefix = process.env.QEMU_LD_PREFIX
if (spawnSync(qemu, ["--version"], { stdio: "ignore" }).status !== 0) {
  console.error(`${qemu} is required to emulate ${cpu}; install qemu-user (Arch: qemu-user, Debian: qemu-user)`)
  process.exit(2)
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-legacy-smoke-"))
const workspace = path.join(root, "workspace")
const config = path.join(root, "config")
const home = path.join(root, "home")
for (const dir of [workspace, config, home]) fs.mkdirSync(dir, { recursive: true })

const env = {
  ...process.env,
  HOME: home,
  OPENCODE_CONFIG_DIR: config,
  OPENCODE_DB: path.join(home, "opencode.db"),
  OPENCODE_TEST_HOME: home,
  OPENCODE_DISABLE_AUTOUPDATE: "true",
  OPENCODE_DISABLE_MODELS_FETCH: "true",
  XDG_CACHE_HOME: path.join(home, "cache"),
  XDG_CONFIG_HOME: path.join(home, "xdg-config"),
  XDG_DATA_HOME: path.join(home, "data"),
  XDG_STATE_HOME: path.join(home, "state"),
  TERM: "xterm-256color",
}
delete env.OPENCODE_CONFIG
delete env.OPENCODE_CONFIG_CONTENT
delete env.OPENCODE_WEB_DIR

const command = (extra) => [...(qemuPrefix ? ["-L", qemuPrefix] : []), "-cpu", cpu, absoluteBinary, ...extra]

function execute(extra, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(qemu, command(extra), {
      cwd: workspace,
      env: { ...env, ...options.env },
    })
    let output = ""
    child.stdout.on("data", (chunk) => (output += chunk))
    child.stderr.on("data", (chunk) => (output += chunk))
    const timer = setTimeout(() => {
      child.kill("SIGKILL")
      reject(new Error(`timed out after ${options.timeout ?? 120_000}ms: ${extra.join(" ")}\n${output.slice(-4000)}`))
    }, options.timeout ?? 120_000)
    child.on("error", (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on("exit", (status) => {
      clearTimeout(timer)
      if (/Illegal instruction|SIGILL|signal 4/i.test(output)) {
        reject(new Error(`legacy CPU compatibility failure while running: ${extra.join(" ")}\n${output.slice(-4000)}`))
        return
      }
      resolve({ status, output })
    })
  })
}

let server
let pluginDir
let failed = false
const checks = []
async function check(name, fn) {
  try {
    await fn()
    checks.push(`ok   ${name}`)
    console.log(`ok   ${name}`)
  } catch (error) {
    failed = true
    checks.push(`FAIL ${name}`)
    console.error(`FAIL ${name}\n${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  }
}

function sse(chunks) {
  return chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n"
}
function textCompletion(text) {
  return sse([
    { choices: [{ delta: { role: "assistant" }, finish_reason: null }], usage: null },
    { choices: [{ delta: { content: text }, finish_reason: null }], usage: null },
    { choices: [{ delta: {}, finish_reason: "stop" }], usage: null },
    { choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } },
  ])
}
function toolCompletion(id, name, input) {
  return sse([
    {
      choices: [
        {
          delta: {
            role: "assistant",
            tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: "" } }],
          },
          finish_reason: null,
        },
      ],
      usage: null,
    },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: JSON.stringify(input) } }] } }] },
    { choices: [{ delta: {}, finish_reason: "tool_calls" }], usage: null },
    { choices: [], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } },
  ])
}

async function startMock() {
  server = http.createServer((request, response) => {
    if (request.method !== "POST" || !request.url?.endsWith("/chat/completions")) {
      response.writeHead(404)
      response.end("not found")
      return
    }
    let body = ""
    request.on("data", (chunk) => (body += chunk))
    request.on("end", () => {
      let parsed = {}
      try {
        parsed = JSON.parse(body)
      } catch {}
      const messages = parsed.messages ?? []
      const hasTool = messages.some((message) => message.role === "tool")
      const lastUser = [...messages].reverse().find((message) => message.role === "user")
      const prompt = typeof lastUser?.content === "string" ? lastUser.content : JSON.stringify(lastUser?.content ?? "")
      let payload
      if (prompt.includes("LEGACY-SHELL") && !hasTool) {
        payload = toolCompletion("call_shell", "shell", { command: "echo SHELL-OK > from-shell.txt" })
      } else if (prompt.includes("LEGACY-WRITE") && !hasTool) {
        payload = toolCompletion("call_write", "write", { path: "from-write.txt", content: "WRITE-OK\n" })
      } else if (hasTool) {
        payload = textCompletion("FATTO-LEGACY")
      } else {
        payload = textCompletion("CIAO-LEGACY")
      }
      response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
      response.end(payload)
    })
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address()
  // A local plugin with package exports exercises import.meta.resolve, which SEA builds omit.
  pluginDir = path.join(root, "plugin")
  fs.mkdirSync(pluginDir, { recursive: true })
  fs.writeFileSync(
    path.join(pluginDir, "package.json"),
    JSON.stringify({ name: "legacy-smoke-plugin", type: "module", exports: { "./server": "./server.js" } }),
  )
  fs.writeFileSync(
    path.join(pluginDir, "server.js"),
    `import fs from "node:fs"
import { fileURLToPath } from "node:url"

export default {
  id: "legacy-smoke-plugin",
  async setup() {
    fs.writeFileSync(fileURLToPath(new URL("./ready.txt", import.meta.url)), "PLUGIN-OK\\n")
  },
}
`,
  )
  const model = {
    name: "Legacy Test Model",
    capabilities: { tools: true, input: ["text"], output: ["text"] },
    cost: { input: 0, output: 0 },
    limit: { context: 100_000, output: 10_000 },
  }
  fs.writeFileSync(
    path.join(config, "opencode.json"),
    JSON.stringify({
      update: "disable",
      plugins: [pluginDir],
      model: "legacy/test-model",
      providers: {
        legacy: {
          name: "Legacy",
          package: "aisdk:@ai-sdk/openai-compatible",
          settings: { apiKey: "test-key", baseURL: `http://127.0.0.1:${port}/v1` },
          models: { "test-model": model },
        },
      },
    }),
  )
}

function stripAnsi(value) {
  return value
    .replace(/\x1b\][^\x07]*\x07/g, "")
    .replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "")
    .replace(/\x1b[()][A-Z0-9]/g, "")
}

async function main() {
  await startMock()

  await check("--version", async () => {
    const result = await execute(["--version"], { timeout: 60_000 })
    if (result.status !== 0) throw new Error(`exit ${result.status}: ${result.output}`)
    if (!/\d+\.\d+\.\d+/.test(result.output)) throw new Error(`unexpected version output: ${result.output}`)
  })

  await check("--help", async () => {
    const result = await execute(["--help"], { timeout: 60_000 })
    if (result.status !== 0) throw new Error(`exit ${result.status}: ${result.output}`)
    if (!result.output.includes("USAGE")) throw new Error("help output is missing USAGE")
  })

  await check("agent loop: write tool", async () => {
    fs.rmSync(path.join(workspace, "from-write.txt"), { force: true })
    const result = await execute(["run", "--standalone", "--auto", "LEGACY-WRITE crea il file e dimmi fatto"], {
      timeout: 240_000,
    })
    if (result.status !== 0) throw new Error(`exit ${result.status}: ${result.output}`)
    if (!result.output.includes("FATTO-LEGACY")) throw new Error(`missing final answer: ${result.output}`)
    const written = fs.readFileSync(path.join(workspace, "from-write.txt"), "utf8")
    if (written !== "WRITE-OK\n") throw new Error(`unexpected file content: ${JSON.stringify(written)}`)
    if (!fs.existsSync(path.join(pluginDir, "ready.txt")))
      throw new Error("local plugin did not run its setup")
  })

  await check("agent loop: shell tool", async () => {
    fs.rmSync(path.join(workspace, "from-shell.txt"), { force: true })
    const result = await execute(["run", "--standalone", "--auto", "LEGACY-SHELL esegui e dimmi fatto"], {
      timeout: 240_000,
    })
    if (result.status !== 0) throw new Error(`exit ${result.status}: ${result.output}`)
    const written = fs.readFileSync(path.join(workspace, "from-shell.txt"), "utf8")
    if (written.trim() !== "SHELL-OK") throw new Error(`unexpected shell output: ${JSON.stringify(written)}`)
  })

  if (tui) {
    await check("TUI renders", async () => {
      const helper = path.join(path.dirname(new URL(import.meta.url).pathname), "tui-pty.py")
      const result = await new Promise((resolve, reject) => {
        const child = spawn(
          "python3",
          [helper, qemu, cpu, absoluteBinary, ...(qemuPrefix ? [qemuPrefix] : [])],
          { env: { ...env, LEGACY_TUI_CWD: workspace } },
        )
        let output = ""
        child.stdout.on("data", (chunk) => (output += chunk))
        child.stderr.on("data", (chunk) => (output += chunk))
        const timer = setTimeout(() => {
          child.kill("SIGKILL")
          reject(new Error(`TUI timed out\n${output.slice(-4000)}`))
        }, 180_000)
        child.on("error", (error) => {
          clearTimeout(timer)
          reject(error)
        })
        child.on("exit", (status) => {
          clearTimeout(timer)
          resolve({ status, output })
        })
      })
      if (result.status === 2)
        throw new Error(`legacy CPU compatibility failure in TUI\n${result.output.slice(-4000)}`)
      if (result.status !== 0) throw new Error(`TUI did not render\n${result.output.slice(-4000)}`)
    })
  }

  server?.close()
  fs.rmSync(root, { recursive: true, force: true })
  if (failed) {
    console.error("\nlegacy x86-64 smoke test FAILED")
    process.exit(1)
  }
  console.log(`\nlegacy x86-64 smoke test passed on emulated ${cpu}`)
}

main().catch((error) => {
  server?.close()
  console.error(error)
  process.exit(1)
})
