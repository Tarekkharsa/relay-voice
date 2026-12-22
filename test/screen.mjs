// Gets the real agent-desktop the way the Install button does, then talks to it as T3 Code would. It needs the internet.
import { NodeHttpClient, NodeServices } from "@effect/platform-node"
import { Effect, Layer } from "effect"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"

process.env.RELAY_FILE = join(mkdtempSync(join(tmpdir(), "relay-screen-")), "relay.json")
const { Integrations, layer } = await import("../src/Integrations.ts"), Store = await import("../src/Store.ts")
const { T3 } = await import("../src/T3.ts"), { Team } = await import("../src/Team.ts"), ours = {}
const t3 = {
  most: Effect.succeed("full-access"),
  tool: (_, { projectId, name, server }) => Effect.sync(() => { if (name !== undefined) ours[name] = server; return { servers: projectId === undefined ? {} : ours } })
}
await Effect.runPromise(Effect.gen(function*() {
  const it = yield* Integrations
  yield* it.install
  yield* it.change("screen", "look")
  console.log(yield* it.all)
}).pipe(Effect.provide(layer.pipe(Layer.provide([Store.layer, Layer.succeed(T3, t3), Layer.succeed(Team, { project: Effect.succeed("p"), office: Effect.succeed("p") })]), Layer.provide([NodeServices.layer, NodeHttpClient.layerUndici])))))

const { command, args } = ours["relay-screen"], gate = spawn(command, args, { stdio: ["pipe", "pipe", "inherit"] }), waiting = new Map()
createInterface({ input: gate.stdout }).on("line", (line) => { const message = JSON.parse(line); waiting.get(message.id)?.(message.result) })
let last = 0
const ask = (method, params = {}) => new Promise((answer) => { waiting.set(++last, answer); gate.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: last, method, params })}\n`) })
const late = setTimeout(() => { console.error("agent-desktop did not answer"); process.exit(1) }, 60_000)
await ask("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } })
const names = (await ask("tools/list")).tools.map(({ name }) => name)
assert.ok(names.includes("desktop_screenshot") && names.includes("desktop_snapshot") && !names.includes("desktop_click"), names.join())
assert.equal((await ask("tools/call", { name: "desktop_click", arguments: { ref_id: "@x:e1" } })).isError, true)
const { content } = await ask("tools/call", { name: "desktop_permissions", arguments: {} })
console.log(content[0].text)
if (process.platform === "darwin") {
  const shot = await ask("tools/call", { name: "desktop_screenshot", arguments: { screen: 0 } })
  console.log("A screenshot:", shot.content.map(({ type, text, data }) => type === "image" ? `a picture of ${data.length} letters` : text.slice(0, 600)).join(" | "))
  for (let i = 0; i < 20; i++) { try { console.log("Relay knows:", readFileSync(join(args[2], "allowed.json"), "utf8")); break } catch { await new Promise((next) => setTimeout(next, 500)) } }
  assert.match(readFileSync(join(args[2], "allowed.json"), "utf8"), /"see":"/)
}
clearTimeout(late)
gate.kill()
console.log("The screen tool works")
