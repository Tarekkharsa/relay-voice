/**
 * The bots at work. Each bot has one lasting thread in T3 Code, its desk, where it has the web, files, the
 * user's projects and helpers. All desks share one T3 project, so the team is also a list in T3 Code itself.
 */
import { Context, Effect, FileSystem, Layer, Queue, Ref, Schema, Semaphore } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { createHash } from "node:crypto"
import { join } from "node:path"
import { config } from "./Config.ts"
import type { Access, Contact, Desk } from "./Domain.ts"
import { Store, type StoreError } from "./Store.ts"
import { T3, T3Error } from "./T3.ts"

export interface Letter {
  readonly contactId: string
  readonly text: string
}

export interface Brief {
  /** Who the bot is. It is told again when this changes. */
  readonly about: string
  /** What was said before the bot had a desk. */
  readonly before: string
}

export class Team extends Context.Service<Team, {
  /** Whether bots can work, or only talk. */
  readonly ready: Effect.Effect<boolean>
  /** What each busy bot is doing right now, by contact id. */
  readonly busy: Effect.Effect<Readonly<Record<string, string>>>
  /**
   * Give a bot something to do, and wait for its answer. A bot that is already working takes the words into
   * that work, and the answer is then `undefined` here, because it goes to whoever asked first. Nobody has to
   * wait: when this is interrupted the bot works on, and its answer arrives through `letters`.
   */
  readonly ask: (who: Contact, brief: Brief, text: string) => Effect.Effect<string | undefined, T3Error | StoreError>
  /** Relay's own project in T3 Code. `office` makes it when it is not there yet. */
  readonly project: Effect.Effect<string | undefined, T3Error>
  readonly office: Effect.Effect<string, T3Error>
  readonly stop: (who: Contact) => Effect.Effect<void, T3Error>
  /** Put a removed bot's thread away in T3 Code. Its files stay. */
  readonly retire: (who: Contact) => Effect.Effect<void>
  /** Give its thread the bot's new name. */
  readonly rename: (who: Contact) => Effect.Effect<void>
  /** The next answer nobody is waiting for: a job that took long, or helpers that finished later. */
  readonly letters: Effect.Effect<Letter>
}>()("relay/Team") {}

const Projects = Schema.Struct({ projects: Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String, workspaceRoot: Schema.String })) })
/** What T3 Code can start right now, with the models it tells about. */
const Able = Schema.Struct({
  providers: Schema.Array(Schema.Struct({
    providerInstanceId: Schema.String,
    /** What it runs. The user can have two of a kind, for example Claude with a subscription and with an API key. */
    driverKind: Schema.optional(Schema.String),
    canRunChildTask: Schema.Boolean,
    omittedModels: Schema.optional(Schema.Number),
    models: Schema.Array(Schema.Struct({ id: Schema.String }))
  }))
})
type Model = { readonly instanceId: string; readonly model: string; readonly options?: Record<string, string> }
/** The bot's own kind of model, else the other kind, else whatever this T3 Code has. Pure. */
export const pickModel = (brain: Contact["brain"], { providers }: typeof Able.Type): Model | undefined => {
  const able = providers.filter((p) => p.canRunChildTask)
  for (const wanted of [config.desks[brain], config.desks[brain === "claude" ? "chatgpt" : "claude"]]) {
    const provider = able.find((p) => p.providerInstanceId === wanted.instanceId) ?? able.find((p) => p.driverKind === wanted.instanceId && p.models.length > 0)
    if (provider === undefined) continue
    const known = provider.models.length === 0 || (provider.omittedModels ?? 0) > 0 || provider.models.some((m) => m.id === wanted.model)
    return known ? { ...wanted, instanceId: provider.providerInstanceId } : { instanceId: provider.providerInstanceId, model: provider.models[0]!.id }
  }
  const other = able.find((p) => p.models.length > 0)
  return other === undefined ? undefined : { instanceId: other.providerInstanceId, model: other.models[0]!.id }
}

const Sent = Schema.Struct({ threadId: Schema.String, runId: Schema.String, link: Schema.optional(Schema.String) })
const Waited = Schema.Struct({ status: Schema.String, timedOut: Schema.Boolean })
const Threads = Schema.Struct({
  threads: Schema.Array(Schema.Struct({
    threadId: Schema.String,
    projectId: Schema.String,
    title: Schema.String,
    link: Schema.optional(Schema.NullOr(Schema.String)),
    updatedAt: Schema.String,
    status: Schema.String,
    latestRunId: Schema.NullOr(Schema.String),
  }))
})
const Read = Schema.Struct({
  thread: Schema.Struct({ pendingRequestCount: Schema.optional(Schema.Number) }),
  items: Schema.Array(Schema.Struct({
    type: Schema.String,
    runId: Schema.NullOr(Schema.String),
    title: Schema.NullOr(Schema.String),
    text: Schema.optional(Schema.NullOr(Schema.String))
  }))
})

/** Said once, because a desk keeps the access it was started with. */
const reach = (access: Access) =>
  access === "full-access"
    ? "The user gave you full access: you can write to, stop and organize every thread, and link computers."
    : "Your access is limited: you cannot write to, stop or organize a thread that has full access, and you cannot link computers. Never say you did."

const over = (status: string) => ["completed", "failed", "interrupted", "cancelled", "rolled_back"].includes(status)
/**
 * T3 Code's own "Snooze → Indefinitely": the thread works on out of sight, and comes back when it has a question,
 * needs an approval or fails. A message wakes it too, so Relay does this after each one.
 */
const outOfSight = { action: "snooze", snoozedUntil: "9999-12-31T23:59:59.000Z" }
const fingerprint = (text: string) => createHash("sha256").update(text).digest("base64url").slice(0, 16)
/** A plain folder name, from a name a bot chose. */
export const folderOf = (who: Contact): string =>
  who.folder ?? (who.name.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || who.id.slice(0, 8))

const steps: Record<string, string> = {
  web_search: "Searching the web",
  web_fetch: "Reading a web page",
  command_execution: "Working on the computer",
  file_change: "Writing a file",
  file_read: "Reading files",
  subagent: "Working with a helper",
  assistant_message: "Writing the answer"
}
/** T3 Code's own tools, by the start of their name. */
const t3Steps: ReadonlyArray<readonly [RegExp, string]> = [
  [/t3_thread_wait/, "Waiting for a thread"],
  [/t3_thread_launch|create_threads/, "Starting a thread"],
  [/t3_thread_send/, "Writing to a thread"],
  [/t3_pending_request/, "Answering a thread"],
  [/delegate_task|^(Agent|Task)$/, "Starting a helper"],
  [/t3_(thread|project|environment)/, "Looking at your threads"],
  [/pull_request|ci_logs/, "Looking at pull requests"]
]
const apps = ["Slack", "Gmail", "Calendar", "Drive", "Jira", "Confluence", "Kibana", "GitHub", "Notion", "Linear", "Outlook", "Teams"]
/** What the user reads while a bot works. Pure. */
export const stepOf = ({ text, type }: { readonly type: string; readonly text?: string | null | undefined }): string | undefined => {
  const tool = /"toolName":"([^"]+)"/.exec(text ?? "")?.[1]
  if (tool === undefined) return steps[type]
  if (/desktop_(snapshot|find|get|is|screenshot|list|wait|permissions)/.test(tool)) return "Looking at your screen"
  if (/desktop_/.test(tool)) return "Using an app"
  if (/claude-in-chrome/.test(tool)) return "Working in Chrome"
  const own = t3Steps.find(([name]) => name.test(tool))
  if (own !== undefined) return own[1]
  // Executor's tools carry the app only in what they are asked to do.
  const app = apps.find((name) => (/executor|call|search/i.test(tool) ? text! : tool).toLowerCase().includes(name.toLowerCase()))
  return app === undefined ? "Using a tool" : `${/search|list|find/i.test(text!) ? "Searching" : "Working in"} ${app}`
}

const make = Effect.gen(function*() {
  const t3 = yield* T3
  const store = yield* Store
  const files = yield* FileSystem.FileSystem
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const letters = yield* Queue.unbounded<Letter>()
  const busy = yield* Ref.make<Readonly<Record<string, string>>>({})
  /** The runs somebody in Relay is waiting for right now. */
  const awaited = new Set<string>()
  const doors = new Map<string, Semaphore.Semaphore>()
  const door = (id: string) => doors.get(id) ?? doors.set(id, Semaphore.makeUnsafe(1)).get(id)!

  const contact = (id: string) => Effect.map(store.get, ({ contacts }) => contacts.find((c) => c.id === id))
  const setDesk = (id: string, change: (desk: Desk | undefined) => Desk) =>
    store.modify((saved) => [undefined, { ...saved, contacts: saved.contacts.map((c) => c.id === id ? { ...c, desk: change(c.desk) } : c) }])
  /** Which tools a new desk gets. Both numbers only go up, so their sum changes with each of them. Zero while the user never chose any. */
  const toolset = Effect.map(store.get, ({ tools }) => tools === undefined ? 0 : tools + config.screen.gate)
  const setBusy = (id: string, step: string | undefined) =>
    Ref.update(busy, (now) => {
      const { [id]: _, ...rest } = now
      return step === undefined ? rest : { ...rest, [id]: step }
    })

  // ------------------------------------------------------------------------------------- the office
  const findProject = t3.tool("t3_project_list", {}, Projects).pipe(
    Effect.map(({ projects }) => projects.find((p) => p.workspaceRoot === config.home)?.id)
  )
  /** The shared folder and its T3 project. */
  const office = Effect.gen(function*() {
    const known = yield* findProject
    if (known !== undefined) return known
    yield* Effect.gen(function*() {
      yield* files.makeDirectory(join(config.home, "bots"), { recursive: true })
      // Relay's sign-in may not add projects, and need not. The command on this computer does it.
      yield* spawner.string(ChildProcess.make(config.t3, ["project", "add", "--title", "Relay", config.home], { cwd: config.emptyDir }))
    }).pipe(
      Effect.timeout("20 seconds"),
      Effect.mapError(() => new T3Error({ why: "refused", message: `Relay could not make its folder ${config.home} in T3 Code.` }))
    )
    const added = yield* findProject
    return added ?? (yield* new T3Error({ why: "refused", message: `T3 Code did not add the folder ${config.home}.` }))
  }).pipe(Semaphore.makeUnsafe(1).withPermits(1))

  // -------------------------------------------------------------------------------------- one bot
  /** A desk is where a bot works, not something the user asked for, so it stays out of their list of threads. */
  const hide = (threadId: string) => t3.tool("t3_thread_organize", { threadId, ...outOfSight }, Schema.Unknown).pipe(Effect.ignore)
  const retire = ({ desk }: Contact) =>
    desk === undefined ? Effect.void : t3.tool("t3_thread_organize", { threadId: desk.threadId, action: "settle" }, Schema.Unknown).pipe(Effect.ignore)
  const start = Effect.fnUntraced(function*(who: Contact, { about, before }: Brief, text: string) {
    const projectId = yield* office
    // An older T3 Code may not have this tool. Then the bot's own kind is the best guess.
    const model = yield* t3.tool("orchestrator_capabilities", {}, Able).pipe(
      Effect.map((able) => pickModel(who.brain, able)),
      Effect.catchIf((e) => e.why === "refused", () => Effect.succeed<Model | undefined>(config.desks[who.brain]))
    )
    if (model === undefined) return yield* new T3Error({ why: "refused", message: "Your bots need Claude or Codex. Sign in to one of them in T3 Code, then ask again." })
    const folder = join("bots", folderOf(who))
    yield* files.makeDirectory(join(config.home, folder), { recursive: true }).pipe(Effect.ignore)
    const access = yield* t3.access, tools = yield* toolset
    const sent = yield* t3.tool("t3_thread_launch", {
      projectId,
      title: `${who.name} (Relay)`,
      runtimeMode: access,
      modelSelection: model,
      message: `${about}\n\n${before}${reach(access)}\n\nYour own folder is ${folder}/. Read ${folder}/MEMORY.md first if it exists.\n\n---\n\n${text}`
    }, Sent)
    yield* setDesk(who.id, () => ({ threadId: sent.threadId, link: sent.link ?? "", heard: "", about: fingerprint(about), access, tools }))
    yield* hide(sent.threadId)
    return sent.runId
  })
  const send = Effect.fnUntraced(function*(who: Contact, desk: Desk, { about }: Brief, text: string) {
    const changed = desk.about !== fingerprint(about)
    const sent = yield* t3.tool("t3_thread_send", {
      threadId: desk.threadId,
      message: changed ? `Your instructions changed. From now on:\n${about}\n\n---\n\n${text}` : text,
      mode: "auto"
    }, Sent)
    if (changed) yield* setDesk(who.id, (now) => ({ ...(now ?? desk), about: fingerprint(about) }))
    yield* hide(desk.threadId)
    return sent.runId
  })

  /** What the bot wrote at the end of a run. */
  const answer = (threadId: string, runId: string) =>
    t3.tool("t3_thread_read", { threadId, view: "messages", limit: 12, maxCharsPerItem: 12_000 }, Read).pipe(
      Effect.map(({ items }) => items.findLast((i) => i.type === "assistant_message" && i.runId === runId)?.text?.trim() ?? "")
    )
  const heard = (id: string, runId: string) => setDesk(id, (desk) => ({ ...desk!, heard: runId }))

  const ask: Team["Service"]["ask"] = (from, brief, text) =>
    Effect.gen(function*() {
      // One at a time for each bot, so two quick requests cannot open two desks.
      const run = yield* Effect.uninterruptible(Effect.gen(function*() {
        const who = (yield* contact(from.id)) ?? from
        // A thread keeps the access and the tools it started with, so the bot moves to a new one. Work goes first.
        const moves = who.desk !== undefined && ((who.desk.access ?? "auto") !== (yield* t3.access) || (who.desk.tools ?? 0) !== (yield* toolset)) && (yield* Ref.get(busy))[from.id] === undefined
        if (moves) yield* retire(who)
        const runId = yield* who.desk === undefined || moves
          ? start(who, brief, text)
          : send(who, who.desk, brief, text).pipe(
            // The user deleted the thread in T3 Code, or gave it more access than Relay has. The bot gets a new one.
            Effect.catchIf((e) => e._tag === "T3Error" && /no longer available|not found|above this caller/i.test(e.message), () => start(who, brief, text))
          )
        if (awaited.has(runId)) return undefined
        awaited.add(runId)
        return { runId, threadId: (yield* contact(from.id))!.desk!.threadId }
      }).pipe(door(from.id).withPermits(1)))
      if (run === undefined) return undefined
      yield* setBusy(from.id, "Thinking")
      return yield* Effect.gen(function*() {
        while (true) {
          const { status } = yield* t3.tool("t3_thread_wait", { ...run, timeoutMs: 30_000 }, Waited)
          if (over(status)) {
            const text = yield* answer(run.threadId, run.runId)
            yield* heard(from.id, run.runId)
            if (status === "interrupted" || status === "cancelled") return "Stopped."
            if (text === "") return yield* new T3Error({ why: "refused", message: `${from.name} stopped without an answer. Its thread in T3 Code shows why. Often Claude or Codex is not signed in there.` })
            if (text.length < 120 && /not logged in|please run \/login/i.test(text)) {
              return yield* new T3Error({ why: "refused", message: `${from.name} cannot work, because T3 Code says it is not signed in: “${text}” Sign in there, then ask again.` })
            }
            return text
          }
          if (status === "waiting") yield* Effect.sleep("2 seconds")
        }
      }).pipe(Effect.ensuring(Effect.sync(() => awaited.delete(run.runId)).pipe(Effect.andThen(setBusy(from.id, undefined)))))
    })

  // -------------------------------------------------------------------------------- watching the team
  /** Finds answers nobody waits for, and keeps `busy` true to life. Every call here stays on this computer. */
  const look = Effect.gen(function*() {
    const { contacts } = yield* store.get
    const team = contacts.filter((c) => c.desk !== undefined)
    if (team.length === 0 || (yield* t3.status).state !== "ready") return false
    const projectId = yield* findProject
    if (projectId === undefined) return false
    const { threads } = yield* t3.tool("t3_thread_list", { projectId, limit: 100 }, Threads)
    let working = false
    for (const { desk, id } of team) {
      const thread = threads.find((t) => t.threadId === desk!.threadId)
      const run = thread?.latestRunId ?? null
      if (thread === undefined || run === null || (run === desk!.heard && over(thread.status))) {
        if (run === null || !awaited.has(run)) yield* setBusy(id, undefined)
        continue
      }
      if (!over(thread.status)) {
        working = true
        const { items, thread: now } = yield* t3.tool("t3_thread_read", { threadId: thread.threadId, view: "activity", limit: 3, maxCharsPerItem: 400 }, Read)
        const last = items.findLast((i) => i.type !== "user_message" && i.type !== "checkpoint")
        yield* setBusy(id, (now.pendingRequestCount ?? 0) > 0
          ? "Needs your OK in T3 Code"
          : (last === undefined ? undefined : stepOf(last)) ?? "Thinking")
        continue
      }
      if (awaited.has(run)) continue // Whoever asked is about to get it.
      const text = yield* answer(thread.threadId, run)
      yield* heard(id, run)
      yield* setBusy(id, undefined)
      if (thread.status === "completed" && text !== "") yield* Queue.offer(letters, { contactId: id, text })
      if (thread.status === "failed") yield* Queue.offer(letters, { contactId: id, text: "I could not finish that. My thread in T3 Code shows why." })
    }
    return working
  })
  yield* look.pipe(
    Effect.orElseSucceed(() => false),
    Effect.flatMap((working) => Effect.sleep(`${Math.min(working ? 1.5 : Infinity, config.deskSeconds)} seconds`)),
    Effect.forever,
    Effect.forkScoped
  )

  return Team.of({
    ready: Effect.map(t3.status, ({ state }) => state === "ready"),
    busy: Ref.get(busy),
    project: findProject,
    office,
    ask,
    stop: Effect.fn("Team.stop")(function*(who) {
      const desk = (yield* contact(who.id))?.desk
      if (desk !== undefined) yield* t3.tool("t3_thread_interrupt", { threadId: desk.threadId, stop: true }, Schema.Unknown)
    }),
    retire,
    rename: ({ desk, name }) =>
      desk === undefined ? Effect.void : t3.tool("t3_thread_update", { threadId: desk.threadId, action: "rename", title: `${name} (Relay)` }, Schema.Unknown).pipe(Effect.ignore),
    letters: Queue.take(letters)
  })
})

export const layer = Layer.effect(Team, make)
