// Gets the real agent-desktop the way the Install button does, then talks to it as T3 Code would. It needs the internet.
// Usage: node test/screen.mjs [apps]    apps: also read, type and click in two apps on this screen. Only for CI, or a screen nobody uses.
import { NodeHttpClient, NodeServices } from "@effect/platform-node"
import { Effect, Layer } from "effect"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"

// As the installer makes it: the app reaches its data through a link.
const home = mkdtempSync(join(tmpdir(), "relay-screen-"))
for (const name of ["app", "data"]) mkdirSync(join(home, name))
symlinkSync("../data", join(home, "app", "data"))
process.env.RELAY_FILE = join(home, "app", "data", "relay.json")
const { Integrations, layer } = await import("../src/Integrations.ts"), Store = await import("../src/Store.ts")
const { T3 } = await import("../src/T3.ts"), { Team } = await import("../src/Team.ts"), ours = {}
const t3 = {
  most: Effect.succeed("full-access"),
  tool: (_, { projectId, name, server }) => Effect.sync(() => { if (name !== undefined) ours[name] = server; return { servers: projectId === undefined ? {} : ours } })
}
let looking
await Effect.runPromise(Effect.gen(function*() {
  const it = yield* Integrations
  yield* it.install
  yield* it.change("screen", "look")
  looking = ours["relay-screen"]
  yield* it.change("screen", "act")
  console.log(yield* it.all)
}).pipe(Effect.provide(layer.pipe(Layer.provide([Store.layer, Layer.succeed(T3, t3), Layer.succeed(Team, { project: Effect.succeed("p"), office: Effect.succeed("p") })]), Layer.provide([NodeServices.layer, NodeHttpClient.layerUndici])))))

const late = setTimeout(() => { console.error("agent-desktop did not answer"); process.exit(1) }, 100_000)
const open = async ({ command, args }) => {
  const gate = spawn(command, args, { stdio: ["pipe", "pipe", "inherit"] }), waiting = new Map()
  createInterface({ input: gate.stdout }).on("line", (line) => { const message = JSON.parse(line); waiting.get(message.id)?.(message.result) })
  let last = 0
  const ask = (method, params = {}) => new Promise((answer) => { waiting.set(++last, answer); gate.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: last, method, params })}\n`) })
  await ask("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } })
  /** Says what went wrong, except when the caller wants to see it. */
  const use = async (name, args = {}, may = false) => {
    const { content, isError } = await ask("tools/call", { name: `desktop_${name}`, arguments: args })
    assert.ok(may || !isError, `${name}: ${content[0].text.slice(0, 900)}`)
    return { content, isError, data: isError ? undefined : JSON.parse(content[0].text).data }
  }
  return { ask, use, close: () => gate.kill() }
}

const look = await open(looking), names = (await look.ask("tools/list")).tools.map(({ name }) => name)
assert.ok(names.includes("desktop_screenshot") && names.includes("desktop_snapshot") && !names.includes("desktop_click"), names.join())
assert.equal((await look.use("click", { ref_id: "@x:e1" }, true)).isError, true)
console.log((await look.use("permissions")).content[0].text)
if (process.platform === "darwin") {
  const { content } = await look.use("screenshot", { screen: 0 })
  assert.ok(content.some(({ type }) => type === "image"), content[0].text)
  const allowed = join(looking.args[2], "allowed.json"), read = () => { try { return readFileSync(allowed, "utf8") } catch { return "" } }
  for (let i = 0; i < 20 && read() === ""; i++) await new Promise((next) => setTimeout(next, 500))
  assert.match(read(), /"see":"/)
}
look.close()

if (process.argv[2] === "apps") {
  const mac = process.platform === "darwin", paper = join(home, "paper.txt"), act = await open(ours["relay-screen"])
  writeFileSync(paper, "Hello ")
  const apps = mac ? { paper: "TextEdit", numbers: "Calculator" } : { paper: "gnome-text-editor", numbers: "gnome-calculator" }
  if (mac) { spawn("open", ["-a", apps.paper, paper]); spawn("open", ["-a", apps.numbers]) }
  else { spawn(apps.paper, ["-s", paper], { stdio: "ignore" }); spawn(apps.numbers, { stdio: "ignore" }) }
  const parts = (value) => typeof value !== "object" || value === null ? [] : [value, ...Object.values(value).flatMap(parts)]
  /** Reads the app until it shows what the test looks for. */
  const find = async (app, wanted) => {
    let text = ""
    for (let i = 0; i < 25; i++) {
      const { content, data, isError } = await act.use("snapshot", { app, max_depth: 40 }, true)
      const found = isError ? undefined : parts(data).find(wanted)
      if (found) return found
      text = content[0].text
      await new Promise((next) => setTimeout(next, 600))
    }
    throw new Error(`Not found in ${app}: ${text.slice(0, 3000)}`)
  }
  const page = await find(apps.paper, (part) => part.ref_id && /^text(field|area|box)$|document/i.test(part.role) && String(part.value ?? "").includes("Hello"))
  await act.use("type", { ref_id: page.ref_id, text: "Relay" })
  await find(apps.paper, (part) => /Relay/.test(part.value ?? ""))
  const five = await find(apps.numbers, (part) => part.ref_id && /button/i.test(part.role) && [part.name, part.description, part.title].some((name) => /^(5|five)$/i.test(name ?? "")))
  await act.use("click", { ref_id: five.ref_id })
  await find(apps.numbers, (part) => !/button/i.test(part.role ?? "") && [part.value, part.name].some((text) => /^\W*5\W*$/.test(text ?? "")))
  console.log("It reads, types and clicks")
  act.close()
}
clearTimeout(late)
console.log("The screen tool works")
process.exit(0)
