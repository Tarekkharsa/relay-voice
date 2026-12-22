import { NodeServices } from "@effect/platform-node"
import { Effect, Fiber, Layer, Schema, Scope } from "effect"
import assert from "node:assert/strict"
import { existsSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import type { Access } from "../src/Domain.ts"

const dir = mkdtempSync(join(tmpdir(), "relay-team-"))
process.env.RELAY_FILE = join(dir, "relay.json")
const kitToday = { id: "kit", name: "Kit", role: "Creates your bots", instructions: "", voice: "bm_george", speed: 1.1, brain: "chatgpt" }
writeFileSync(process.env.RELAY_FILE, JSON.stringify({ contacts: [kitToday], messages: [{ contactId: "kit", from: "you", text: "Hi", at: "2026-12-01T00:00:00Z" }] }))
process.env.RELAY_DESK_SECONDS = "0.1"
process.env.RELAY_HOME = join(dir, "Relay")
process.env.RELAY_T3 = join(import.meta.dirname, "fake-t3.mjs")
const Store = await import("../src/Store.ts")
const { T3, T3Error } = await import("../src/T3.ts")
const { Team, layer, pickModel, stepOf } = await import("../src/Team.ts")

const able = (providerInstanceId: string, models: ReadonlyArray<string>, canRunChildTask = true, driverKind = providerInstanceId) => ({ providerInstanceId, driverKind, canRunChildTask, models: models.map((id) => ({ id })) })

/** T3 Code, reduced to one project and its threads. The test decides when a run ends. */
const fakeT3 = () => {
  const threads = new Map<string, { runs: Array<{ id: string; status: string; text: string }> }>()
  const calls: Array<{ name: string; args: any }> = []
  let gone = false
  const run = (threadId: string) => {
    const { runs } = threads.get(threadId)!
    const last = runs.at(-1)
    if (last?.status === "running") return last.id
    runs.push({ id: `${threadId}-${runs.length + 1}`, status: "running", text: "" })
    return runs.at(-1)!.id
  }
  const finish = (threadId: string, text: string, status = "completed") => Object.assign(threads.get(threadId)!.runs.at(-1)!, { status, text })
  const answer = Effect.fnUntraced(function*(name: string, args: any) {
    calls.push({ name, args })
    if (name === "t3_project_list") return { projects: existsSync(process.env.RELAY_HOME!) ? [{ id: "p", title: "Relay", workspaceRoot: process.env.RELAY_HOME }] : [] }
    if (name === "orchestrator_capabilities") return { providers: [able("claudeAgent", ["claude-sonnet-5-5"]), able("codex", ["gpt-6.2-sol"])] }
    if (name === "t3_thread_launch") {
      const threadId = `t${threads.size + 1}`
      threads.set(threadId, { runs: [] })
      return { threadId, runId: run(threadId), link: "https://t3.test" }
    }
    if (name === "t3_thread_send") {
      if (gone) { gone = false; return yield* new T3Error({ why: "refused", message: "T3 Code: Thread t1 is no longer available." }) }
      return { threadId: args.threadId, runId: run(args.threadId) }
    }
    if (name === "t3_thread_wait") {
      while (true) {
        const now = threads.get(args.threadId)!.runs.find((r) => r.id === args.runId)!
        if (now.status !== "running") return { status: now.status, timedOut: false }
        yield* Effect.sleep("5 millis")
      }
    }
    if (name === "t3_thread_list") return { threads: [...threads].map(([threadId, { runs }]) => ({ threadId, projectId: "p", title: threadId, updatedAt: "", status: runs.at(-1)!.status, latestRunId: runs.at(-1)!.id })) }
    if (name === "t3_thread_read") {
      return { thread: {}, items: args.view === "activity" ? [{ type: "web_search", runId: null, title: null }] : threads.get(args.threadId)!.runs.map((r) => ({ type: "assistant_message", runId: r.id, title: null, text: r.text })) }
    }
    return {}
  })
  let access: Access = "auto"
  const service = T3.of({
    most: Effect.succeed("full-access"), access: Effect.sync(() => access), allow: (wanted) => Effect.sync(() => { access = wanted; return true }),
    status: Effect.succeed({ state: "ready", text: "" }),
    signIn: () => Effect.die("no"), signedIn: () => Effect.die("no"), signOut: Effect.void, code: () => Effect.succeed(undefined),
    tool: (name, args, schema) => Effect.flatMap(answer(name, args), (value) => Effect.orDie(Schema.decodeUnknownEffect(schema)(value)))
  })
  return { service, calls, finish, run, lose: () => { gone = true }, named: (name: string) => calls.filter((c) => c.name === name) }
}
type Fake = ReturnType<typeof fakeT3>
const run = <A, E>(fake: Fake, body: (team: (typeof Team)["Service"], store: (typeof Store.Store)["Service"]) => Effect.Effect<A, E, Scope.Scope>) =>
  Effect.runPromise(Effect.gen(function*() { return yield* body(yield* Team, yield* Store.Store) }).pipe(
    Effect.scoped,
    Effect.provide(layer.pipe(Layer.provideMerge(Store.layer), Layer.provide([Layer.succeed(T3, fake.service), NodeServices.layer])))
  ))
const brief = { about: "You are Kit.", before: "" }

test("a bot gets one lasting desk, takes new words into its work, and late answers are never lost", async () => {
  const fake = fakeT3()
  await run(fake, (team, store) =>
    Effect.gen(function*() {
      const kit = Effect.map(store.get, ({ contacts }) => contacts.find((c) => c.id === "kit")!)
      const first = yield* Effect.forkChild(team.ask(yield* kit, brief, "Find releases"))
      while ((yield* kit).desk === undefined) yield* Effect.sleep("5 millis")
      assert.equal(yield* team.ask(yield* kit, brief, "Only the newest"), undefined)
      fake.finish("t1", "  Version 5.  ")
      assert.equal(yield* Fiber.join(first), "Version 5.")
      assert.equal(fake.named("t3_thread_launch").length, 1)
      const launch = fake.named("t3_thread_launch")[0]!.args
      assert.deepEqual([launch.projectId, launch.runtimeMode, launch.modelSelection.instanceId], ["p", "auto", "codex"])
      assert.match(launch.message, /^You are Kit\.[\s\S]*bots\/kit\/[\s\S]*Find releases$/)
      // The desk is hidden again after each message, so the user only sees threads they asked for.
      const hidden = fake.named("t3_thread_organize").map((c) => [c.args.threadId, c.args.action])
      assert.deepEqual(hidden, [["t1", "snooze"], ["t1", "snooze"]])

      // The call ends while the desk works on. The answer still comes.
      const second = yield* Effect.forkChild(team.ask(yield* kit, brief, "Long job"))
      while (fake.named("t3_thread_send").length < 2) yield* Effect.sleep("5 millis")
      yield* Effect.sleep("30 millis")
      yield* Fiber.interrupt(second)
      fake.finish("t1", "Long job done.")
      assert.deepEqual(yield* team.letters, { contactId: "kit", text: "Long job done." })
      assert.deepEqual(yield* team.busy, {})

      // A changed bot is told who it is now, once.
      const third = yield* Effect.forkChild(team.ask(yield* kit, { ...brief, about: "You are Kit, a poet." }, "Hi"))
      while (fake.named("t3_thread_send").length < 3) yield* Effect.sleep("5 millis")
      yield* Effect.sleep("30 millis")
      fake.finish("t1", "Hello.")
      yield* Fiber.join(third)
      assert.match(fake.named("t3_thread_send")[2]!.args.message, /a poet[\s\S]*Hi$/)
    }))
  // Relay was closed while helpers finished and woke the bot up.
  fake.run("t1")
  fake.finish("t1", "The helpers are done.")
  await run(fake, (team) => Effect.map(team.letters, (letter) => assert.equal(letter.text, "The helpers are done.")))
})

test("a bot moves to a new desk when the user changes its tools", async () => {
  const fake = fakeT3()
  await run(fake, (team, store) => Effect.gen(function*() {
    const kit = Effect.map(store.get, ({ contacts }) => contacts.find((c) => c.id === "kit")!)
    yield* store.modify((saved) => [undefined, { ...saved, contacts: saved.contacts.map(({ desk: _, ...c }) => c) }])
    const ask = Effect.fnUntraced(function*(thread: string) {
      const asked = yield* Effect.forkChild(team.ask(yield* kit, brief, "Hi"))
      yield* Effect.sleep("40 millis")
      fake.finish(thread, "Hello.")
      assert.equal(yield* Fiber.join(asked), "Hello.")
    })
    yield* ask("t1")
    yield* ask("t1")
    yield* store.modify((saved) => [undefined, { ...saved, tools: 1 }])
    yield* ask("t2")
    yield* ask("t2")
    assert.equal(fake.named("t3_thread_launch").length, 2)
  }))
})

test("a bot moves to a new desk when the user changes its access", async () => {
  const fake = fakeT3()
  await run(fake, (team, store) =>
    Effect.gen(function*() {
      yield* store.modify((s) => [undefined, { ...s, contacts: s.contacts.map(({ desk: _, ...c }) => c) }])
      const kit = Effect.map(store.get, ({ contacts }) => contacts.find((c) => c.id === "kit")!)
      const ask = Effect.fnUntraced(function*(thread: string, text: string) {
        const asked = yield* Effect.forkChild(team.ask(yield* kit, { ...brief, before: "We spoke." }, text))
        while ((yield* kit).desk?.threadId !== thread || !fake.calls.some((c) => c.args.message?.endsWith(text))) yield* Effect.sleep("5 millis")
        yield* Effect.sleep("20 millis")
        fake.finish(thread, "Done.")
        yield* Fiber.join(asked)
      })
      yield* ask("t1", "One")
      yield* fake.service.allow("full-access")
      yield* ask("t2", "Two")
      yield* ask("t2", "Three")
      const launched = fake.named("t3_thread_launch").map((c) => c.args)
      assert.deepEqual(launched.map((a) => a.runtimeMode), ["auto", "full-access"])
      assert.match(launched[1]!.message, /We spoke\./)
      assert.deepEqual(fake.named("t3_thread_organize").filter((c) => c.args.action === "settle").map((c) => c.args.threadId), ["t1"])
      assert.equal((yield* kit).desk!.access, "full-access")
    }))
})

test("a desk the user deleted is replaced, and a failed one says so", async () => {
  const fake = fakeT3()
  await run(fake, (team, store) =>
    Effect.gen(function*() {
      yield* store.modify((s) => [undefined, { ...s, contacts: s.contacts.map((c) => ({ ...c, desk: { threadId: "t1", link: "", heard: "", about: "" } })) }])
      const atlas = (yield* store.get).contacts[0]!
      fake.lose()
      const asked = yield* Effect.forkChild(Effect.result(team.ask(atlas, brief, "Hi")))
      while (fake.named("t3_thread_launch").length === 0) yield* Effect.sleep("5 millis")
      yield* Effect.sleep("30 millis")
      fake.finish("t1", "", "failed")
      const result = yield* Fiber.join(asked)
      assert.equal(result._tag, "Failure")
    }))
})

test("a bot works with whatever the user has in T3 Code", () => {
  const pick = (...providers: Array<ReturnType<typeof able>>) => { const { instanceId, model } = pickModel("claude", { providers }) ?? { instanceId: "", model: "" }; return `${instanceId} ${model}`.trim() }
  const codex = able("codex", ["gpt-6.2-sol"])
  assert.equal(pick(codex, able("claudeAgent", ["claude-sonnet-5-5"])), "claudeAgent claude-sonnet-5-5")
  assert.equal(pick(able("claudeAgent", ["claude-sonnet-5-5"], false), codex), "codex gpt-6.2-sol") // Claude is not signed in
  // A second Claude, with an API key, when the first one is off.
  assert.equal(pick(codex, able("claudeAgent", ["claude-sonnet-5-5"], false), able("claude_key", ["claude-sonnet-5-5"], true, "claudeAgent")), "claude_key claude-sonnet-5-5")
  assert.equal(pick(able("claudeAgent", ["claude-6"])), "claudeAgent claude-6")
  assert.equal(pick(able("opencode", ["big-pickle"])), "opencode big-pickle")
  assert.equal(pick(able("codex", [], false)), "")
})

test("the user reads what a bot is doing, with the name of the app", () => {
  const tool = (toolName: string, input: object = {}) => stepOf({ type: "dynamic_tool", text: JSON.stringify({ toolName, input }) })
  assert.equal(stepOf({ type: "web_search" }), "Searching the web")
  assert.equal(tool("mcp__t3-code__t3_thread_wait"), "Waiting for a thread")
  assert.equal(tool("mcp__t3-code__t3_thread_send", { message: "Ask in Slack" }), "Writing to a thread")
  assert.equal(tool("mcp__claude_ai_Slack__slack_search_public"), "Searching Slack")
  assert.equal(tool("mcp__executor__call", { path: "google.calendar.events.create" }), "Working in Calendar")
  assert.equal(tool("mcp__weather__now", { city: "Drive" }), "Using a tool")
  assert.equal(stepOf({ type: "reasoning" }), undefined)
})
