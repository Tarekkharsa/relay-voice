/**
 * What the bots can reach besides T3 Code: the screen, the user's apps, and every tool server in T3 Code. The user turns
 * each one on or off here. It counts only for Relay's bots, because it is saved for their project in T3 Code.
 */
import { Clock, Context, Effect, FileSystem, Layer, Ref, Schedule, Schema, Semaphore } from "effect"
import { HttpClient } from "effect/http"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { createHash } from "node:crypto"
import { homedir } from "node:os"
import { join } from "node:path"
import { type App, isHere } from "./Apps.ts"
import * as CodexScreen from "./CodexScreen.ts"
import { config, inPath } from "./Config.ts"
import type { Integration, Reach } from "./Domain.ts"
import { Store, type StoreError } from "./Store.ts"
import { T3, T3Error } from "./T3.ts"
import { Team } from "./Team.ts"

export class IntegrationError extends Schema.TaggedError<IntegrationError>()("IntegrationError", { message: Schema.String }) {}

export class Integrations extends Context.Service<Integrations, {
  readonly all: Effect.Effect<ReadonlyArray<Integration>, T3Error>
  /**
   * The answer is false when T3 Code never gave Relay full access, which it asks for a change of tools. Relay then
   * remembers the change, and `goOn` makes it once the user allowed that.
   */
  readonly change: (id: string, reach: Reach) => Effect.Effect<boolean, T3Error | StoreError | IntegrationError>
  readonly goOn: Effect.Effect<void>
  /** Only the screen: Relay gets everything else from where the user already has it. */
  readonly install: Effect.Effect<void, IntegrationError>
  readonly remove: Effect.Effect<void, T3Error | StoreError | IntegrationError>
}>()("relay/Integrations") {}

/** A tool server, as T3 Code tells about it. What Relay does not know about it goes back unchanged. */
const Server = Schema.Record(Schema.String, Schema.Unknown)
const Servers = Schema.Struct({ servers: Schema.Record(Schema.String, Server) })
type Servers = (typeof Servers.Type)["servers"]
const isOn = (server: typeof Server.Type | undefined) => server !== undefined && server.enabled !== false

const Allowed = Schema.fromJsonString(Schema.Struct({ see: Schema.optional(Schema.String), use: Schema.optional(Schema.String) }))

const screen = "relay-screen", executor = "executor", manager = "relay-bots"
const chrome = "fcoeoabgfenejglbffodgkkbkcdhcgfn"
const mac = process.platform === "darwin"
const profiles = mac ? join(homedir(), "Library", "Application Support") : process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config")
/** The browsers that Claude in Chrome supports, and where they keep their profiles on a Mac and on Linux. */
const browsers: ReadonlyArray<App & { readonly profiles: string }> = ([
  ["Google Chrome", "com.google.Chrome", "Google/Chrome", "google-chrome", "google-chrome-stable"],
  ["Google Chrome Beta", "com.google.Chrome.beta", "Google/Chrome Beta", "google-chrome-beta"],
  ["Chromium", "org.chromium.Chromium", "Chromium", "chromium", "chromium-browser"],
  ["Microsoft Edge", "com.microsoft.edgemac", "Microsoft Edge", "microsoft-edge"],
  ["Brave Browser", "com.brave.Browser", "BraveSoftware/Brave-Browser", "BraveSoftware/Brave-Browser", "brave-browser"],
  ["Arc", "company.thebrowser.Browser", "Arc/User Data", "arc"],
  ["Vivaldi", "com.vivaldi.Vivaldi", "Vivaldi", "vivaldi"]
] as const).map(([name, id, onMac, onLinux, ...commands]) => ({ name, id, files: [`${name}.app`], commands: [onLinux, ...commands], profiles: join(profiles, mac ? onMac : onLinux) }))
const chatgpt: App = { name: "ChatGPT", id: "com.openai.codex", files: ["ChatGPT.app", "Codex.app"], commands: [] }

const make = Effect.gen(function*() {
  const t3 = yield* T3
  const team = yield* Team
  const store = yield* Store
  const http = HttpClient.followRedirects(yield* HttpClient.HttpClient, 5)
  const files = yield* FileSystem.FileSystem
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const kit = config.screen, folder = kit.folder
  const codexScreen = yield* CodexScreen.make
  const one = yield* Semaphore.make(1)
  const getting = yield* Ref.make<"no" | "installing" | "failed">("no")
  /** What waits for the user's OK in T3 Code. */
  const pending = yield* Ref.make<{ readonly id: string; readonly reach: Reach; readonly until: number } | undefined>(undefined)

  const there = (path: string) => files.exists(path).pipe(Effect.orElseSucceed(() => false))
  const installed = there(join(folder, "agent-desktop"))
  const onThisComputer = (app: App) => isHere(app).pipe(Effect.provideService(FileSystem.FileSystem, files), Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner))
  /** macOS can keep a browser's folder closed for Relay. That says nothing about the extension, so it is not "missing". */
  const inChrome = Effect.gen(function*() {
    let closed: string | undefined
    for (const browser of browsers) {
      const names = yield* files.readDirectory(browser.profiles).pipe(Effect.catch((error) => {
        if (error.reason._tag !== "NotFound") closed ??= browser.name
        return Effect.succeed([])
      }))
      for (const name of names) {
        if ((name === "Default" || name.startsWith("Profile ")) && (yield* there(join(browser.profiles, name, "Extensions", chrome)))) return { state: "ready" as const, app: browser.name }
      }
    }
    if (closed !== undefined) return { state: "unknown" as const, app: closed }
    for (const browser of browsers) if (yield* onThisComputer(browser)) return { state: "missing" as const, app: browser.name }
    return { state: "missing" as const }
  })
  const codex = Effect.gen(function*() {
    const ready = yield* codexScreen.installed
    // It exists only for a Mac, and for Windows, where Relay does not run.
    if (!ready && !mac) return []
    return [{
      id: "codex",
      state: ready ? "ready" as const : "missing" as const,
      reach: ready && (yield* codexScreen.isOn) ? "on" as const : "off" as const,
      ...(yield* onThisComputer(chatgpt)) ? { app: chatgpt.name } : {}
    }]
  })

  const serversOf = (args: { readonly projectId?: string }) => Effect.map(t3.tool("t3_mcp_servers_read", args, Servers), ({ servers }) => servers)
  /** Every server in T3 Code, and what Relay's own project says about it. */
  const servers = Effect.gen(function*() {
    const projectId = yield* team.project
    const [everywhere, ours] = yield* Effect.all([serversOf({}), projectId === undefined ? Effect.succeed<Servers>({}) : serversOf({ projectId })], { concurrency: 2 })
    return { everywhere, ours }
  })

  const all: Integrations["Service"]["all"] = Effect.gen(function*() {
    const [{ everywhere, ours }, inBrowser, inCodex] = yield* Effect.all([servers, inChrome, codex], { concurrency: 3 })
    const on = (name: string) => isOn(ours[name] ?? everywhere[name])
    const state = yield* Ref.get(getting), ready = yield* installed
    const allowed = yield* files.readFileString(join(folder, "allowed.json")).pipe(Effect.flatMap(Schema.decodeEffect(Allowed)), Effect.orElseSucceed(() => undefined))
    const args = ours[screen]?.args, version = yield* files.readFileString(join(folder, "version")).pipe(Effect.orElseSucceed(() => ""))
    return [
      {
        id: "screen",
        state: state === "installing" ? state : ready ? "ready" : state === "failed" ? state : kit.file === undefined ? "impossible" : "missing",
        reach: !ready || !on(screen) ? "off" : Array.isArray(args) && args.includes("act") ? "act" : "look",
        ...(ready ? { version } : {}),
        ...(process.platform !== "darwin" ? {} : { allowed: allowed === undefined ? {} : { see: allowed.see === "granted", use: allowed.use === "granted" } })
      },
      ...inCodex,
      { id: "chrome", ...inBrowser, reach: "on" },
      { id: "apps", state: everywhere[executor] !== undefined || inPath(executor) !== undefined ? "ready" : "missing", reach: on(executor) ? "on" : "off" },
      ...[...new Set([...Object.keys(everywhere), ...Object.keys(ours)])]
        // Relay's own Call button for the agents is no tool for a bot, and every bot has the ones for managing bots.
        .filter((name) => ![screen, executor, manager, "relay"].includes(name))
        .map((name): Integration => ({ id: `server:${name}`, state: "ready", reach: on(name) ? "on" : "off" }))
    ]
  })

  const node = join(config.root, "..", "tools", "node")
  /** A thread keeps the tools it started with, so each bot moves to a new one with its next task. */
  const moveOn = store.modify((saved) => [undefined, { ...saved, tools: (saved.tools ?? 0) + 1 }])
  /** Every bot gets the tools for bots, as soon as the user has allowed Relay to give tools. */
  const giveBotTools = Effect.gen(function*() {
    if ((yield* t3.most) !== "full-access") return false
    const args = [join(config.root, "src", "BotDoor.ts"), String(config.port)], command = (yield* there(node)) ? node : process.execPath
    const { ours } = yield* servers, now = ours[manager]
    if (isOn(now) && now?.command === command && JSON.stringify(now.args) === JSON.stringify(args)) return true
    yield* t3.tool("t3_mcp_server_update", { projectId: yield* team.office, name: manager, server: { command, args } }, Schema.Unknown)
    yield* moveOn
    return true
  }).pipe(one.withPermits(1))
  yield* giveBotTools.pipe(
    Effect.orElseSucceed(() => false),
    Effect.flatMap((done) => done ? Effect.void : Effect.fail("later")),
    Effect.retry(Schedule.spaced("20 seconds")),
    Effect.forkScoped
  )

  const set = Effect.fnUntraced(function*(id: string, reach: Reach) {
    const { everywhere, ours } = yield* servers
    const name = id === "screen" ? screen : id === "apps" ? executor : id.replace(/^server:/, "")
    const server = yield* Effect.gen(function*() {
      if (id === "screen") {
        if (reach === "off") return null
        if (!(yield* installed)) return yield* new IntegrationError({ message: "Install it first." })
        // The installer keeps this link to Node. Its real place can go away with the next update of Node.
        return { command: (yield* there(node)) ? node : process.execPath, args: [join(config.root, "src", "ScreenGate.ts"), reach === "act" ? "act" : "look", folder] }
      }
      if (everywhere[name] !== undefined) return { enabled: reach !== "off" }
      if (id === "apps") {
        const command = inPath(executor)
        if (reach === "off") return null
        if (command === undefined) return yield* new IntegrationError({ message: "Executor is not installed on this computer." })
        return { command, args: ["mcp"] }
      }
      if (ours[name] === undefined) return yield* new IntegrationError({ message: "T3 Code does not have this one any more." })
      return { ...ours[name], enabled: reach !== "off" }
    })
    // Taking away what is not there is done already.
    if (server === null && ours[name] === undefined) return
    yield* t3.tool("t3_mcp_server_update", { projectId: yield* team.office, name, server }, Schema.Unknown)
    yield* moveOn
  })

  const change = Effect.fn("Integrations.change")(function*(id: string, reach: Reach) {
    // This one belongs to Codex, not to T3 Code, so it needs nothing from there.
    if (id === "codex") {
      yield* codexScreen.turn(reach !== "off").pipe(Effect.mapError(({ message }) => new IntegrationError({ message })))
      yield* moveOn
      return true
    }
    if ((yield* t3.most) !== "full-access") {
      yield* Ref.set(pending, { id, reach, until: (yield* Clock.currentTimeMillis) + 10 * 60_000 })
      return false
    }
    yield* Ref.set(pending, undefined)
    yield* set(id, reach)
    return true
  }, one.withPermits(1))

  /** One file for this computer, with a checksum that Relay knows. No install script of somebody else runs. */
  const download = Effect.gen(function*() {
    if (kit.file === undefined) return yield* new IntegrationError({ message: "This does not work on this kind of computer yet." })
    const response = yield* http.get(kit.file.url).pipe(Effect.flatMap((response) => Effect.all([Effect.succeed(response.status), response.arrayBuffer])), Effect.timeout("2 minutes"),
      Effect.mapError(() => new IntegrationError({ message: "The download did not work. Is this computer online?" })))
    const bytes = new Uint8Array(response[1])
    if (response[0] !== 200) return yield* new IntegrationError({ message: `The download did not work (${response[0]}).` })
    if (createHash("sha256").update(bytes).digest("hex") !== kit.file.sum) return yield* new IntegrationError({ message: "The download is damaged or was changed, so Relay did not install it." })
    yield* Effect.gen(function*() {
      const fresh = `${folder}.new`
      yield* files.remove(fresh, { recursive: true, force: true })
      yield* files.makeDirectory(fresh, { recursive: true })
      yield* files.writeFile(join(fresh, "kit.tar.gz"), bytes)
      yield* spawner.string(ChildProcess.make("tar", ["-xzf", "kit.tar.gz"], { cwd: fresh }))
      yield* files.remove(join(fresh, "kit.tar.gz"))
      yield* files.writeFileString(join(fresh, "version"), kit.version)
      yield* files.remove(folder, { recursive: true, force: true })
      yield* files.rename(fresh, folder)
    }).pipe(Effect.mapError(() => new IntegrationError({ message: `Relay could not write to ${folder}.` })))
    if (!(yield* installed)) return yield* new IntegrationError({ message: "The download holds something else than expected." })
  })

  return Integrations.of({
    all,
    change,
    goOn: Effect.gen(function*() {
      const next = yield* Ref.getAndSet(pending, undefined)
      if (next !== undefined && next.until > (yield* Clock.currentTimeMillis)) yield* change(next.id, next.reach)
    }).pipe(Effect.catch((error) => Effect.logWarning(`The change of tools did not work: ${error.message}`))),
    install: Effect.gen(function*() {
      if ((yield* Ref.getAndSet(getting, "installing")) === "installing") return
      yield* download.pipe(Effect.onExit((exit) => Ref.set(getting, exit._tag === "Success" ? "no" : "failed")))
    }),
    remove: Effect.gen(function*() {
      if (!(yield* change("screen", "off"))) return yield* new IntegrationError({ message: "Turn it off first." })
      yield* files.remove(folder, { recursive: true, force: true }).pipe(Effect.mapError(() => new IntegrationError({ message: `Relay could not remove ${folder}.` })))
      yield* Ref.set(getting, "no")
    })
  })
})

export const layer = Layer.effect(Integrations, make)
