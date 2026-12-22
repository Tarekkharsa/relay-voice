import { NodeServices } from "@effect/platform-node"
import { Effect, Layer, Schema, Scope } from "effect"
import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

process.env.RELAY_FILE = join(mkdtempSync(join(tmpdir(), "relay-needs-")), "relay.json")
process.env.RELAY_DESK_SECONDS = "0.02"
process.env.RELAY_LONG_SECONDS = "0.1"
const { Needs, layer } = await import("../src/Needs.ts")
const Store = await import("../src/Store.ts")
const { T3, T3Error } = await import("../src/T3.ts")

interface Thread { threadId: string; title?: string; status: string; run?: string; mode?: string; waiting?: boolean; by?: string; snoozed?: boolean; place?: string }
/** T3 Code, reduced to a list of threads. The test changes them. */
const fakeT3 = () => {
  const threads = new Map<string, Thread>(), questions = new Map<string, unknown>(), sent: Array<any> = []
  let away = false
  const put = (thread: Thread) => { threads.set(thread.threadId, thread) }
  const answer = Effect.fnUntraced(function*(name: string, args: any) {
    if (away) return yield* new T3Error({ why: "offline", message: "away" })
    if (name === "t3_environment_links") return { links: [{ environmentId: "laptop", label: "Laptop", status: "reachable", access: "auto" }, { environmentId: "old", label: "Old", status: "offline", access: "auto" }] }
    if (name === "t3_thread_list") {
      return { threads: [...threads.values()].filter((t) => t.place === args.environmentId).map((t) => ({
        threadId: t.threadId, title: t.title ?? t.threadId, link: `[x](t3-thread://v2/env/${t.threadId})`, status: t.status, latestRunId: t.run ?? "1", runtimeMode: t.mode ?? "auto",
        createdBy: t.by ?? "user", snoozed: t.snoozed ?? false, waitingForInput: t.waiting ?? false, updatedAt: new Date().toISOString()
      })) }
    }
    if (name === "t3_thread_read") return { items: [{ type: "assistant_message", runId: threads.get(args.threadId)!.run ?? "1", text: "**Tests** pass.\n\nMore." }] }
    if (args.action === "list") return { requestIds: questions.has(args.threadId) ? [`r-${args.threadId}`] : [] }
    if (args.action === "read") return { questions: questions.get(args.threadId) }
    sent.push(args)
    return { sequence: 1 }
  })
  const service = T3.of({
    most: Effect.succeed("auto"), access: Effect.succeed("auto"), allow: () => Effect.succeed(true), status: Effect.succeed({ state: "ready", text: "" }),
    signIn: () => Effect.die("no"), signedIn: () => Effect.die("no"), signOut: Effect.void, code: () => Effect.succeed(undefined),
    tool: (name, args, schema) => Effect.flatMap(answer(name, args), (value) => Effect.orDie(Schema.decodeUnknownEffect(schema)(value)))
  })
  return { service, put, questions, sent, away: (now: boolean) => { away = now } }
}
const run = <A, E>(fake: ReturnType<typeof fakeT3>, body: (needs: (typeof Needs)["Service"], store: (typeof Store.Store)["Service"]) => Effect.Effect<A, E, Scope.Scope>) =>
  Effect.runPromise(Effect.gen(function*() { return yield* body(yield* Needs, yield* Store.Store) }).pipe(
    Effect.scoped,
    Effect.provide(layer.pipe(Layer.provideMerge(Store.layer), Layer.provide([Layer.succeed(T3, fake.service), NodeServices.layer])))
  ))
const pick = { id: "db", question: "Which database?", options: [{ label: "Postgres", value: "pg" }, { label: "SQLite" }] }
const until = <A>(look: Effect.Effect<ReadonlyArray<A>>, enough: (all: ReadonlyArray<A>) => boolean) =>
  Effect.gen(function*() { while (!enough(yield* look)) yield* Effect.sleep("5 millis"); return yield* look }).pipe(Effect.timeout("5 seconds"))

test("threads that wait are found on every computer, and an answer goes to the right one once", async () => {
  const fake = fakeT3()
  fake.put({ threadId: "login", title: "Login fix", status: "running", waiting: true })
  fake.put({ threadId: "deploy", status: "running", waiting: true })
  fake.put({ threadId: "far", status: "running", waiting: true, place: "laptop", mode: "full-access" })
  fake.put({ threadId: "desk", status: "running", waiting: true })
  fake.put({ threadId: "later", status: "running", waiting: true, snoozed: true })
  fake.put({ threadId: "yesterday", status: "failed" })
  fake.questions.set("login", [pick]).set("far", [pick, { id: "why", question: "Why?" }])
  await run(fake, (needs, store) =>
    Effect.gen(function*() {
      yield* store.modify((s) => [undefined, { ...s, contacts: s.contacts.map((c) => ({ ...c, desk: { threadId: "desk", link: "", heard: "", about: "" } })) }])
      const all = yield* until(needs.all, (all) => all.length === 3 && all.some((n) => n.threadId === "far"))
      assert.deepEqual(all.map((n) => [n.kind, n.threadId, n.computer, n.locked]).sort(), [["approval", "deploy", "this computer", false], ["question", "far", "Laptop", true], ["question", "login", "this computer", false]])
      assert.equal(all.at(-1)!.kind, "approval")
      assert.deepEqual(yield* needs.computers, [{ name: "Laptop", access: "auto", awake: true }, { name: "Old", access: "auto", awake: false }])
      const login = all.find((n) => n.threadId === "login")!
      assert.deepEqual([login.text, login.address, login.questions[0]!.options.map((o) => o.value)], ["Which database?", "t3code://threads/env/login", ["pg", "SQLite"]])
      yield* needs.answer(login.id, "pg")
      assert.deepEqual(fake.sent, [{ action: "respond", requestId: "r-login", threadId: "login", answers: { db: "pg" } }])
      yield* Effect.sleep("60 millis") // T3 Code still lists it, and Relay does not ask again.
      assert.ok(!(yield* needs.all).some((n) => n.threadId === "login"))
      assert.match((yield* Effect.flip(needs.answer(login.id, "pg"))).message, /answered already/)
      assert.match((yield* Effect.flip(needs.answer(all.find((n) => n.threadId === "far")!.id, "x"))).message, /more than one question/)
    }))
})

test("only news is told: a failure, a long job that ended, and nothing from before", async () => {
  const fake = fakeT3()
  fake.put({ threadId: "old", status: "failed" })
  for (const threadId of ["long", "helper", "broken"]) fake.put({ threadId, status: "running", by: threadId === "long" ? "user" : "agent" })
  await run(fake, (needs) =>
    Effect.gen(function*() {
      yield* Effect.sleep("150 millis")
      fake.put({ threadId: "quick", status: "running" })
      yield* Effect.sleep("40 millis")
      for (const threadId of ["long", "quick"]) fake.put({ threadId, status: "completed" })
      fake.put({ threadId: "helper", status: "completed", by: "agent" })
      fake.put({ threadId: "broken", status: "failed", by: "agent" })
      const told = [yield* needs.news, yield* needs.news].map((n) => `${n.kind} ${n.threadId}: ${n.text}`).sort()
      assert.deepEqual(told, ["done long: Tests pass.", "failed broken: Tests pass."])
      yield* Effect.sleep("60 millis")
      assert.deepEqual((yield* needs.all).map((n) => n.threadId), ["broken", "long"])
      fake.away(true) // T3 Code restarts. Nothing is lost and nothing is told twice.
      yield* Effect.sleep("60 millis")
      fake.away(false)
      yield* Effect.sleep("60 millis")
      assert.equal((yield* needs.all).length, 2)
      fake.put({ threadId: "long", status: "running", run: "2" }) // The user went on there.
      yield* until(needs.all, (all) => all.length === 1)
    }))
})
