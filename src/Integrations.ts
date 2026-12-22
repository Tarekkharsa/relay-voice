/**
 * What the bots can reach besides T3 Code: the screen, the user's apps, and every tool server in T3 Code. The user turns
 * each one on or off here. It counts only for Relay's bots, because it is saved for their project in T3 Code.
 */
import { Clock, Context, Effect, FileSystem, Layer, Ref, Schema, Semaphore } from "effect"
import { HttpClient } from "effect/http"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { createHash } from "node:crypto"
import { homedir } from "node:os"
import { join } from "node:path"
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

const screen = "relay-screen", executor = "executor"
const chrome = "fcoeoabgfenejglbffodgkkbkcdhcgfn"
/** Where the browsers that Claude in Chrome supports keep their profiles. */
const browsers = process.platform === "darwin"
  ? ["Google/Chrome", "Google/Chrome Beta", "Chromium", "Microsoft Edge", "BraveSoftware/Brave-Browser", "Arc/User Data", "Vivaldi"].map((name) => join(homedir(), "Library", "Application Support", name))
  : ["google-chrome", "google-chrome-beta", "chromium", "microsoft-edge", "BraveSoftware/Brave-Browser", "vivaldi"].map((name) => join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), name))

const make = Effect.gen(function*() {
  const t3 = yield* T3
  const team = yield* Team
  const store = yield* Store
  const http = HttpClient.followRedirects(yield* HttpClient.HttpClient, 5)
  const files = yield* FileSystem.FileSystem
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const kit = config.screen, folder = kit.folder
  const one = yield* Semaphore.make(1)
  const getting = yield* Ref.make<"no" | "installing" | "failed">("no")
  /** What waits for the user's OK in T3 Code. */
  const pending = yield* Ref.make<{ readonly id: string; readonly reach: Reach; readonly until: number } | undefined>(undefined)

  const there = (path: string) => files.exists(path).pipe(Effect.orElseSucceed(() => false))
  const installed = there(join(folder, "agent-desktop"))
  const inChrome = Effect.gen(function*() {
    for (const browser of browsers) {
      const profiles = yield* files.readDirectory(browser).pipe(Effect.orElseSucceed(() => []))
      for (const profile of profiles) {
        if ((profile === "Default" || profile.startsWith("Profile ")) && (yield* there(join(browser, profile, "Extensions", chrome)))) return true
      }
    }
    return false
  })

  const serversOf = (args: { readonly projectId?: string }) => Effect.map(t3.tool("t3_mcp_servers_read", args, Servers), ({ servers }) => servers)
  /** Every server in T3 Code, and what Relay's own project says about it. */
  const servers = Effect.gen(function*() {
    const projectId = yield* team.project
    const [everywhere, ours] = yield* Effect.all([serversOf({}), projectId === undefined ? Effect.succeed<Servers>({}) : serversOf({ projectId })], { concurrency: 2 })
    return { everywhere, ours }
  })

  const all: Integrations["Service"]["all"] = Effect.gen(function*() {
    const { everywhere, ours } = yield* servers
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
      { id: "chrome", state: (yield* inChrome) ? "ready" : "missing", reach: "on" },
      { id: "apps", state: everywhere[executor] !== undefined || inPath(executor) !== undefined ? "ready" : "missing", reach: on(executor) ? "on" : "off" },
      ...[...new Set([...Object.keys(everywhere), ...Object.keys(ours)])]
        // Relay's own Call button for the agents is no tool for a bot.
        .filter((name) => ![screen, executor, "relay"].includes(name))
        .map((name): Integration => ({ id: `server:${name}`, state: "ready", reach: on(name) ? "on" : "off" }))
    ]
  })

  const node = join(config.root, "..", "tools", "node")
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
    // A thread keeps the tools it started with, so each bot moves to a new one with its next task.
    yield* store.modify((saved) => [undefined, { ...saved, tools: (saved.tools ?? 0) + 1 }])
  })

  const change = Effect.fn("Integrations.change")(function*(id: string, reach: Reach) {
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
