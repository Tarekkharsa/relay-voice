import { NodeHttpClient, NodeServices } from "@effect/platform-node"
import { Effect, Layer, Schema } from "effect"
import assert from "node:assert/strict"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { after, test } from "node:test"
import type { Access, Reach } from "../src/Domain.ts"
import { fromBot, toBot } from "../src/ScreenGate.ts"

const dir = mkdtempSync(join(tmpdir(), "relay-integrations-"))
// A download that is not what Relay expects.
const site = createServer((_, response) => response.end("something else"))
await new Promise<void>((ready) => site.listen(0, "127.0.0.1", ready))
after(() => site.close())
process.env.RELAY_FILE = join(dir, "relay.json")
process.env.RELAY_SCREEN_KIT = `http://127.0.0.1:${(site.address() as AddressInfo).port}`
process.env.XDG_CONFIG_HOME = join(dir, "config")
process.env.PATH = `${join(dir, "bin")}${delimiter}${process.env.PATH}`
mkdirSync(join(dir, "bin"))
writeFileSync(join(dir, "bin", "executor"), "")
chmodSync(join(dir, "bin", "executor"), 0o755)
const { config } = await import("../src/Config.ts")
const Store = await import("../src/Store.ts")
const { T3 } = await import("../src/T3.ts")
const { Team } = await import("../src/Team.ts")
const { Integrations, layer } = await import("../src/Integrations.ts")

/** T3 Code's tool servers: for everybody, and for Relay's own project. */
const fake = (everywhere: Record<string, any> = {}) => {
  const ours: Record<string, any> = {}
  let most: Access = "full-access"
  const service = T3.of({
    most: Effect.sync(() => most), access: Effect.succeed("auto"), allow: () => Effect.succeed(true), status: Effect.succeed({ state: "ready", text: "" }),
    signIn: () => Effect.die("no"), signedIn: () => Effect.die("no"), signOut: Effect.void, code: () => Effect.succeed(undefined),
    tool: (name, args, schema) => Effect.suspend(() => {
      if (name === "t3_mcp_server_update") {
        assert.equal(args.projectId, "p", "never for every agent")
        if (args.server === null) delete ours[args.name as string]
        else ours[args.name as string] = args.server
      }
      return Effect.orDie(Schema.decodeUnknownEffect(schema)({ servers: args.projectId === "p" ? ours : everywhere }))
    })
  })
  return { service, ours, allow: (access: Access) => { most = access } }
}
const team = Team.of({ ready: Effect.succeed(true), busy: Effect.succeed({}), project: Effect.succeed("p"), office: Effect.succeed("p"), ask: () => Effect.never, stop: () => Effect.void, retire: () => Effect.void, letters: Effect.never })
const run = <A, E>(t3: ReturnType<typeof fake>, body: (it: (typeof Integrations)["Service"], store: (typeof Store.Store)["Service"]) => Effect.Effect<A, E>) =>
  Effect.runPromise(Effect.gen(function*() { return yield* body(yield* Integrations, yield* Store.Store) }).pipe(
    Effect.provide(layer.pipe(Layer.provideMerge(Store.layer), Layer.provide([Layer.succeed(T3, t3.service), Layer.succeed(Team, team), NodeServices.layer, NodeHttpClient.layerUndici])))
  ))
const reaches = (it: (typeof Integrations)["Service"]) => Effect.map(it.all, (all) => Object.fromEntries(all.map(({ id, reach, state }) => [id, `${state} ${reach}`])))

test("tools go on and off for Relay's bots only, and the bots then get a new thread", async () => {
  const secret = { enabled: true, url: "https://linear.test/mcp", headers: { authorization: { stored: true } } }
  const t3 = fake({ linear: secret, relay: { url: "http://localhost:4820/mcp" } })
  t3.ours.notes = secret
  await run(t3, (it, store) => Effect.gen(function*() {
    assert.deepEqual(yield* reaches(it), { screen: "missing off", chrome: "missing on", apps: "ready off", "server:linear": "ready on", "server:notes": "ready on" })
    const before = (yield* store.get).tools ?? 0
    assert.equal(yield* it.change("server:linear", "off"), true)
    assert.deepEqual(t3.ours.linear, { enabled: false })
    yield* it.change("server:notes", "off")
    assert.deepEqual(t3.ours.notes, { ...secret, enabled: false }, "a secret stays stored")
    yield* it.change("apps", "on")
    assert.deepEqual(t3.ours.executor, { command: join(dir, "bin", "executor"), args: ["mcp"] })
    assert.equal((yield* store.get).tools, before + 3)
    yield* it.change("apps", "off")
    assert.equal(t3.ours.executor, undefined)
    assert.match((yield* Effect.flip(it.change("screen", "look"))).message, /Install it first/)
  }))
})

test("without full access Relay changes nothing, and makes the change once the user allowed it", async () => {
  const t3 = fake()
  t3.allow("auto")
  await run(t3, (it) => Effect.gen(function*() {
    assert.equal(yield* it.change("apps", "on"), false)
    assert.deepEqual(t3.ours, {})
    t3.allow("full-access")
    yield* it.goOn
    assert.deepEqual(t3.ours.executor.args, ["mcp"])
    yield* it.change("apps", "off")
    yield* it.goOn
    assert.deepEqual(t3.ours, {}, "only once")
  }))
})

test("a changed download is refused, and what is installed can be used and removed", async () => {
  const t3 = fake(), program = join(config.screen.folder, "agent-desktop")
  await run(t3, (it) => Effect.gen(function*() {
    assert.match((yield* Effect.flip(it.install)).message, /damaged or was changed/)
    assert.equal(existsSync(program), false)
    assert.equal((yield* reaches(it)).screen, "failed off")
    mkdirSync(config.screen.folder, { recursive: true })
    writeFileSync(program, "")
    for (const reach of ["look", "act"] satisfies ReadonlyArray<Reach>) {
      yield* it.change("screen", reach)
      assert.deepEqual(t3.ours["relay-screen"].args, [join(config.root, "src", "ScreenGate.ts"), reach, config.screen.folder])
      assert.equal((yield* reaches(it)).screen, `ready ${reach}`)
    }
    yield* it.remove
    assert.deepEqual([t3.ours, existsSync(config.screen.folder)], [{}, false])
  }))
})

test("a bot that may only look cannot click, whatever it sends", () => {
  const call = (name: string, args = {}) => JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })
  const passed = (level: "look" | "act", line: string) => { const next = fromBot(level, line); return next !== undefined && "pass" in next ? JSON.parse(next.pass).params : undefined }
  assert.equal(passed("look", call("desktop_click")), undefined)
  assert.ok(passed("act", call("desktop_click")))
  for (const name of ["desktop_batch", "desktop_clipboard_get", "desktop_sandbox_exec", "desktop_drag", "nonsense"]) assert.equal(passed("act", call(name)), undefined, name)
  assert.deepEqual(passed("look", call("desktop_screenshot", { app: "Mail", output_path: "/tmp/x" })).arguments, { app: "Mail" })
  assert.deepEqual(passed("act", call("desktop_launch", { app: "Terminal", args: ["-e", "x"] })).arguments, { app: "Terminal" })
  assert.equal(fromBot("look", `[${call("desktop_click")}]`), undefined, "several at once")
  const twice = `{"id":1,"method":"tools/list","method":"tools/call","params":{"name":"desktop_get","name":"desktop_click"}}`
  assert.equal(passed("look", twice), undefined, "agent-desktop reads the same words as Relay")
  const list = toBot("look", JSON.stringify({ id: 2, result: { tools: [{ name: "desktop_click" }, { name: "desktop_screenshot", inputSchema: { type: "object", properties: { app: {}, output_path: {} } } }] } }))
  assert.deepEqual(JSON.parse(list!).result.tools, [{ name: "desktop_screenshot", inputSchema: { type: "object", properties: { app: {} } } }])
})
