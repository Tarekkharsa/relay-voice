/**
 * What waits for the user: every thread in T3 Code that has a question, needs an approval, failed or finished a long
 * job, also on linked computers. It is only kept in memory, because T3 Code knows it all.
 */
import { Clock, Context, Effect, Layer, Queue, Ref, Schema } from "effect"
import { config } from "./Config.ts"
import { Access, type Computer, type Need, Question } from "./Domain.ts"
import { threadAddress } from "./Reply.ts"
import { Store } from "./Store.ts"
import { T3, T3Error } from "./T3.ts"

export class Needs extends Context.Service<Needs, {
  /** Questions first, then approvals, failures and finished work. The newest of each comes first. */
  readonly all: Effect.Effect<ReadonlyArray<Need>>
  /** The user's other computers, as T3 Code links them. */
  readonly computers: Effect.Effect<ReadonlyArray<Computer>>
  /** Answer a thread's one question. The thread goes on at once. */
  readonly answer: (id: string, answer: string) => Effect.Effect<void, T3Error>
  /** The next one that just appeared. */
  readonly news: Effect.Effect<Need>
}>()("relay/Needs") {}

const Threads = Schema.Struct({
  threads: Schema.Array(Schema.Struct({
    threadId: Schema.String,
    title: Schema.String,
    link: Schema.optional(Schema.NullOr(Schema.String)),
    status: Schema.String,
    latestRunId: Schema.NullOr(Schema.String),
    runtimeMode: Schema.String,
    createdBy: Schema.optional(Schema.String),
    snoozed: Schema.optional(Schema.Boolean),
    waitingForInput: Schema.optional(Schema.Boolean),
    updatedAt: Schema.String
  }))
})
type Thread = (typeof Threads.Type)["threads"][number]
const Requests = Schema.Struct({ requestIds: Schema.Array(Schema.String) })
const Request = Schema.Struct({
  questions: Schema.Array(Schema.Struct({
    id: Schema.String,
    question: Schema.String,
    options: Schema.optional(Schema.Array(Schema.Struct({ label: Schema.String, value: Schema.optional(Schema.String), description: Schema.optional(Schema.NullOr(Schema.String)) }))),
    multiSelect: Schema.optional(Schema.Boolean)
  }))
})
const Messages = Schema.Struct({
  items: Schema.Array(Schema.Struct({ type: Schema.String, runId: Schema.NullOr(Schema.String), text: Schema.optional(Schema.NullOr(Schema.String)) }))
})
const Links = Schema.Struct({
  links: Schema.Array(Schema.Struct({ environmentId: Schema.String, label: Schema.String, status: Schema.String, access: Schema.optional(Schema.NullOr(Schema.String)) }))
})

/** A computer with T3 Code: this one, or one the user linked to it. */
interface Place {
  readonly environmentId?: string
  readonly computer?: string
  /** How much Relay may do there. */
  readonly access: string
}
/** What Relay saw of a thread before, so it only tells about what happened since. */
interface Seen {
  readonly run: string | null
  readonly over: boolean
  readonly since: number
  /** The result or failure of this run, while it is still news. */
  readonly need?: Need
}

const order: ReadonlyArray<Need["kind"]> = ["question", "approval", "failed", "done"]
const isOver = (status: string) => !["queued", "preparing", "starting", "running", "waiting"].includes(status)
const rank = (access: string) => (Access.literals as ReadonlyArray<string>).indexOf(access)
/** The first paragraph, plain enough for a small card and for a voice. */
const brief = (text: string) => {
  const first = text.trim().split(/\n\s*\n/)[0]!.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`#]+/g, "").replace(/\s+/g, " ").trim()
  return first.length <= 220 ? first : `${first.slice(0, 220).replace(/\s+\S*$/, "")}…`
}

const make = Effect.gen(function*() {
  const t3 = yield* T3
  const store = yield* Store
  const now = yield* Ref.make<ReadonlyMap<string, ReadonlyArray<Need>>>(new Map())
  const news = yield* Queue.unbounded<Need>()
  const computers = yield* Ref.make<ReadonlyArray<Computer>>([])
  /** Answered here. T3 Code may still list a question for a moment. */
  const answered = new Set<string>()
  const seen = new Map<string, Seen>()

  const where = ({ environmentId }: { readonly environmentId?: string | undefined }) => environmentId === undefined ? {} : { environmentId }
  const about = (place: Place, thread: Thread, kind: Need["kind"], id: string, text: string, more: Partial<Need> = {}): Need => {
    const address = threadAddress(thread.link ?? "")
    return {
      id, kind, text, title: thread.title, threadId: thread.threadId, at: thread.updatedAt, questions: [],
      locked: rank(thread.runtimeMode) > rank(place.access),
      ...where(place),
      ...(place.computer === undefined ? {} : { computer: place.computer }),
      ...(address === undefined ? {} : { address }),
      ...more
    }
  }

  /** The question a thread waits with. No question means that it wants an approval, which T3 Code keeps for itself. */
  const waiting = Effect.fnUntraced(function*(place: Place, thread: Thread, before: ReadonlyArray<Need>) {
    const target = { threadId: thread.threadId, ...where(place) }
    const { requestIds } = yield* t3.tool("t3_pending_request", { action: "list", ...target }, Requests)
    const requestId = requestIds.find((id) => !answered.has(id))
    if (requestId === undefined) return requestIds.length > 0 ? undefined : about(place, thread, "approval", `ok:${thread.threadId}:${thread.latestRunId}`, "It wants to do something that needs your OK.")
    const known = before.find((need) => need.requestId === requestId)
    const questions = known?.questions ?? (yield* t3.tool("t3_pending_request", { action: "read", requestId, ...target }, Request)).questions.map((q): Question => ({
      id: q.id,
      question: q.question,
      options: (q.options ?? []).map(({ description, label, value }) => ({ label, value: value ?? label, ...(description ? { description } : {}) })),
      several: q.multiSelect ?? false
    }))
    return about(place, thread, "question", requestId, brief(questions[0]?.question ?? "It has a question."), { requestId, questions })
  })
  /** What a thread that just ended says. */
  const ended = Effect.fnUntraced(function*(place: Place, thread: Thread, kind: "done" | "failed") {
    const { items } = yield* t3.tool("t3_thread_read", { threadId: thread.threadId, view: "messages", limit: 6, maxCharsPerItem: 1500, ...where(place) }, Messages)
    const last = items.findLast((i) => i.type === "assistant_message" && i.runId === thread.latestRunId)?.text ?? ""
    return about(place, thread, kind, `${kind}:${thread.threadId}:${thread.latestRunId}`, brief(last) || (kind === "done" ? "It is finished." : "It stopped before it was finished."))
  })

  const look = Effect.fnUntraced(function*(place: Place) {
    const key = place.environmentId ?? ""
    const { contacts } = yield* store.get
    const desks = new Set(contacts.map((c) => c.desk?.threadId))
    const { threads } = yield* t3.tool("t3_thread_list", { allProjects: true, settled: false, includeSubagents: false, limit: 100, ...where(place) }, Threads)
    const time = yield* Clock.currentTimeMillis
    const known = yield* Ref.get(now)
    const before = known.get(key)
    const found: Array<Need> = []
    for (const thread of threads) {
      if (desks.has(thread.threadId) || thread.snoozed === true) continue
      const name = `${key}/${thread.threadId}`, old = seen.get(name), over = isOver(thread.status), same = old?.run === thread.latestRunId
      let need = same ? old?.need : undefined
      // What ended before Relay looked is not news.
      if (over && !(same && old.over) && before !== undefined) {
        if (thread.status === "failed") need = yield* ended(place, thread, "failed")
        // The user is still there for a quick answer, and has left during a long job. A thread that an agent started
        // reports to that agent.
        else if (thread.status === "completed" && thread.createdBy !== "agent" && same && time - old.since >= config.longSeconds * 1000) need = yield* ended(place, thread, "done")
      }
      if (!over) need = undefined
      if (need?.kind === "done" && time - Date.parse(need.at) > config.doneMinutes * 60_000) need = undefined
      seen.set(name, { run: thread.latestRunId, over, since: same ? old!.since : time, ...(need === undefined ? {} : { need }) })
      const wait = thread.waitingForInput === true ? yield* waiting(place, thread, before ?? []) : need
      if (wait !== undefined) found.push(wait)
    }
    yield* Ref.update(now, (all) => new Map(all).set(key, found))
    if (before === undefined) return
    yield* Queue.offerAll(news, found.filter((need) => !before.some(({ id }) => id === need.id)))
  })
  const forget = (key: string) => Ref.update(now, (all) => new Map([...all].filter(([place]) => place !== key)))

  const here = Effect.gen(function*() {
    if ((yield* t3.status).state !== "ready") return yield* Effect.andThen(Ref.set(computers, []), Ref.set(now, new Map()))
    yield* look({ access: yield* t3.access })
  })
  /** The user's other computers. A slow one must not hold up the news from this one. */
  const elsewhere = Effect.gen(function*() {
    if ((yield* t3.status).state !== "ready") return
    const { links } = yield* t3.tool("t3_environment_links", {}, Links)
    yield* Ref.set(computers, links.map((l) => ({ name: l.label, access: l.access ?? "auto", awake: l.status === "reachable" })))
    const awake = links.filter((l) => l.status === "reachable"), access = yield* t3.access
    for (const key of (yield* Ref.get(now)).keys()) if (key !== "" && !awake.some((l) => l.environmentId === key)) yield* forget(key)
    yield* Effect.forEach(awake, (l) => Effect.ignore(look({
      environmentId: l.environmentId,
      computer: l.label,
      access: rank(l.access ?? "auto") < rank(access) ? l.access ?? "auto" : access
    })), { concurrency: 4, discard: true })
  })
  // A look that failed changes nothing. The next one comes soon, and the widget says when T3 Code is away.
  const regularly = (work: Effect.Effect<void, unknown>, seconds: number) =>
    work.pipe(Effect.ignore, Effect.andThen(Effect.sleep(`${seconds} seconds`)), Effect.forever, Effect.forkScoped)
  yield* regularly(here, config.deskSeconds)
  yield* regularly(elsewhere, config.deskSeconds * 4)

  const all = Effect.gen(function*() {
    const several = (yield* Ref.get(computers)).length > 0
    return [...(yield* Ref.get(now)).values()].flat()
      .map((need) => several && need.computer === undefined ? { ...need, computer: "this computer" } : need)
      .sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || b.at.localeCompare(a.at))
  })

  return Needs.of({
    all,
    computers: Ref.get(computers),
    news: Queue.take(news),
    answer: Effect.fn("Needs.answer")(function*(id, answer) {
      const need = (yield* all).find((need) => need.id === id)
      const [question] = need?.questions ?? []
      if (need?.requestId === undefined || question === undefined) return yield* new T3Error({ why: "refused", message: "That question was answered already." })
      if (need.questions.length > 1) return yield* new T3Error({ why: "refused", message: "This thread has more than one question. Answer them in T3 Code, or tell a bot." })
      yield* t3.tool("t3_pending_request", { action: "respond", requestId: need.requestId, threadId: need.threadId, ...where(need), answers: { [question.id]: answer } }, Schema.Unknown)
      answered.add(need.requestId)
      yield* Ref.update(now, (places) => new Map([...places].map(([key, needs]) => [key, needs.filter((n) => n.id !== id)])))
    })
  })
})

export const layer = Layer.effect(Needs, make)
