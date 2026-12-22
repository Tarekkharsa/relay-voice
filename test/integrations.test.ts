import { NodeHttpClient, NodeServices } from "@effect/platform-node"
import { Effect, Layer, Schema } from "effect"
import assert from "node:assert/strict"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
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
process.env.CODEX_HOME = join(dir, "codex")
process.env.RELAY_CODEX = join(import.meta.dirname, "fake-codex.mjs")
process.env.RELAY_HOME = join(dir, "home")
process.env.PATH = `${join(dir, "bin")}${delimiter}${process.env.PATH}`
mkdirSync(join(dir, "bin"))
writeFileSync(join(dir, "bin", "executor"), "")
chmodSync(join(dir, "bin", "executor"), 0o755)
const { config } = await import("../src/Config.ts")
const Store = await import("../src/Store.ts")
const { T3 } = await import("../src/T3.ts")
const { Team } = await import("../src/Team.ts")
const { Integrations, layer } = await import("../src/Integrations.ts")
const { isApp, isHere } = await import("../src/Apps.ts")
const { withSwitch } = await import("../src/CodexScreen.ts")
mkdirSync(config.emptyDir, { recursive: true })

/** T3 Code's tool servers: for everybody, and for Relay's own project. */
const fake = (everywhere: Record<string, any> = {}) => {
  const ours: Record<string, any> = {}
  /** The tools for bots, which every bot gets by itself. */
  const managers: Array<any> = []
  let most: Access = "full-access"
  const service = T3.of({
    most: Effect.sync(() => most), access: Effect.succeed("auto"), allow: () => Effect.succeed(true), status: Effect.succeed({ state: "ready", text: "" }),
    signIn: () => Effect.die("no"), signedIn: () => Effect.die("no"), signOut: Effect.void, code: () => Effect.succeed(undefined),
    tool: (name, args, schema) => Effect.suspend(() => {
      if (name === "t3_mcp_server_update") {
        assert.equal(args.projectId, "p", "never for every agent")
        if (args.server === null) delete ours[args.name as string]
        else if (args.name === "relay-bots") managers.push(args.server)
        else ours[args.name as string] = args.server
      }
      return Effect.orDie(Schema.decodeUnknownEffect(schema)({ servers: args.projectId !== "p" ? everywhere : { ...ours, ...(managers.length > 0 ? { "relay-bots": managers.at(-1) } : {}) } }))
    })
  })
  return { service, ours, managers, allow: (access: Access) => { most = access } }
}
const team = Team.of({ ready: Effect.succeed(true), busy: Effect.succeed({}), project: Effect.succeed("p"), office: Effect.succeed("p"), ask: () => Effect.never, stop: () => Effect.void, retire: () => Effect.void, rename: () => Effect.void, letters: Effect.never })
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
    const { codex, ...others } = yield* reaches(it)
    assert.equal(codex, process.platform === "darwin" ? "missing off" : undefined, "only a Mac can have it")
    assert.deepEqual(others, { screen: "missing off", chrome: "missing on", apps: "ready off", "server:linear": "ready on", "server:notes": "ready on" })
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

test("Codex computer use goes on and off for Relay's bots only, in their own folder", async () => {
  const t3 = fake(), file = join(config.home, ".codex", "config.toml")
  t3.allow("auto") // It asks nothing from T3 Code.
  mkdirSync(config.codex.screen, { recursive: true })
  await run(t3, (it, store) => Effect.gen(function*() {
    assert.equal((yield* reaches(it)).codex, "ready on", "Codex gives it to every bot on ChatGPT until the user says no")
    const before = (yield* store.get).tools ?? 0
    assert.equal(yield* it.change("codex", "off"), true)
    assert.match(readFileSync(file, "utf8"), /"unified-computer-use@openai-bundled"\]\nenabled = false/)
    assert.equal((yield* store.get).tools, before + 1, "the bots get a new thread")
    assert.deepEqual(t3.ours, {})
    yield* it.change("codex", "on")
    assert.equal((yield* reaches(it)).codex, "ready on")
    writeFileSync(file, `[plugins."computer-use@openai-bundled"]\nenabled = true\n`)
    assert.match((yield* Effect.flip(it.change("codex", "off"))).message, /You set Codex computer use yourself/)
  }))
})

test("Relay's lines in the file for Codex never touch what the user wrote there", () => {
  const mine = 'model = "x"\n\n[features]\ngoals = true', once = withSwitch(mine, false)!
  assert.ok(once.startsWith(`${mine}\n\n# Relay: `))
  assert.equal(withSwitch(once, false), once)
  assert.equal(withSwitch(withSwitch(once, true)!, false), once)
})

test("an app counts by its id, wherever it is", async () => {
  const chrome = { name: "Google Chrome", id: "com.google.Chrome", files: ["Google Chrome.app"], commands: [] }
  const plist = (id: string) => Buffer.from(`<key>CFBundleIdentifier</key><string>${id}</string>`)
  assert.ok(isApp(plist("com.google.Chrome"), chrome.id))
  assert.ok(isApp(Buffer.from("bplist00\x5f\x10\x11com.google.Chrome\x08", "latin1"), chrome.id))
  assert.equal(isApp(plist("com.google.Chrome.beta"), chrome.id), false)
  const all = join(dir, "Applications"), mine = join(dir, "me", "Applications"), about = join(mine, "Google Chrome.app", "Contents")
  const found = () => Effect.runPromise(isHere(chrome, [all, mine]).pipe(Effect.provide(NodeServices.layer)))
  mkdirSync(about, { recursive: true })
  writeFileSync(join(about, "Info.plist"), plist("org.somebody.else"))
  assert.equal(await found(), false)
  writeFileSync(join(about, "Info.plist"), plist(chrome.id))
  assert.equal(await found(), true)
})

test("a browser that nobody may look into is not called missing", { skip: process.platform === "darwin" || process.getuid?.() === 0 }, async () => {
  const browser = join(dir, "config", "google-chrome")
  mkdirSync(join(browser, "Default", "Extensions", "fcoeoabgfenejglbffodgkkbkcdhcgfn"), { recursive: true })
  const chrome = () => run(fake(), (it) => Effect.map(it.all, (all) => all.find(({ id }) => id === "chrome")))
  assert.deepEqual(await chrome(), { id: "chrome", state: "ready", app: "Google Chrome", reach: "on" })
  chmodSync(browser, 0)
  try { assert.deepEqual(await chrome(), { id: "chrome", state: "unknown", app: "Google Chrome", reach: "on" }) } finally { chmodSync(browser, 0o755) }
})

test("every bot gets the tools for bots once, when the user has allowed Relay to give tools", async () => {
  const t3 = fake()
  t3.allow("auto")
  await run(t3, () => Effect.sleep("50 millis"))
  assert.deepEqual(t3.managers, [])
  t3.allow("full-access")
  for (let i = 0; i < 2; i++) await run(t3, (it) => Effect.andThen(Effect.sleep("50 millis"), Effect.map(reaches(it), (all) => assert.equal(all["server:relay-bots"], undefined))))
  assert.deepEqual(t3.managers.map(({ args }) => args), [[join(config.root, "src", "BotDoor.ts"), String(config.port)]])
})
