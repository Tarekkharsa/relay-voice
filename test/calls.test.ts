import { NodeServices } from "@effect/platform-node"
import { Effect, FileSystem, Layer, Result, type Scope } from "effect"
import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

process.env.RELAY_CODEX = join(import.meta.dirname, "fake-codex.mjs")
process.env.OPENAI_API_KEY = "paid-key"
process.env.RELAY_FILE = join(mkdtempSync(join(tmpdir(), "relay-calls-")), "relay.json")
// Settings are read once, when the modules load.
const { allows } = await import("../src/Door.ts")
const Calls = await import("../src/Calls.ts")
const { config } = await import("../src/Config.ts")
const Store = await import("../src/Store.ts")

/** `account` is what the user's own Codex is signed in with. */
const run = <A, E>(account: string, body: (calls: (typeof Calls.Calls)["Service"]) => Effect.Effect<A, E, Scope.Scope>) => {
  process.env.FAKE_ACCOUNT = account
  return Effect.runPromise(
    Effect.gen(function*() {
      yield* (yield* FileSystem.FileSystem).makeDirectory(config.emptyDir, { recursive: true })
      return yield* body(yield* Calls.Calls)
    }).pipe(Effect.scoped, Effect.provide(Calls.layer.pipe(Layer.provideMerge(Store.layer), Layer.provideMerge(NodeServices.layer))))
  )
}
const dial = <A>(offer: string, body: (call: import("../src/Calls.ts").Call) => Effect.Effect<A>) =>
  run("chatgpt", (calls) =>
    Effect.gen(function*() {
      assert.deepEqual(yield* calls.turnOn, {})
      assert.deepEqual(yield* calls.status, { state: "ready", text: "me@example.com · plus" })
      return yield* Effect.result(Effect.flatMap(calls.open({ offer, prompt: "", history: [] }), body))
    }))

test("a ChatGPT call connects, passes words on, and never sees a paid API key", async () => {
  const result = await dial("offer", (call) =>
    Effect.gen(function*() {
      assert.equal(call.answer, "answer to offer")
      yield* call.tell("hi")
      assert.deepEqual(yield* call.next, { type: "line", from: "you", text: "Hi. Bye." })
      assert.deepEqual(yield* call.next, { type: "line", from: "bot", text: "developer hi undefined" })
      yield* call.tell("handover")
      assert.deepEqual(yield* call.next, { type: "asked", text: "Fix it" })
      yield* call.tell("tool")
      assert.match(JSON.stringify(yield* call.next), /tried to use a tool, so Relay ended/)
    }))
  assert.ok(Result.isSuccess(result))
})
test("a refused call explains why", async () => {
  const result = await dial("limit", () => Effect.void)
  assert.ok(Result.isFailure(result) && result.failure.message === "ChatGPT voice: usage limit reached")
})

test("live voice is the user's choice, and spends nothing but a ChatGPT plan", async () => {
  const open = (calls: (typeof Calls.Calls)["Service"]) => Effect.result(calls.open({ offer: "offer", prompt: "", history: [] }))
  await run("chatgpt", (calls) =>
    Effect.gen(function*() {
      yield* calls.turnOn
      yield* calls.turnOff
      assert.equal((yield* calls.status).state, "off")
      assert.ok(Result.isFailure(yield* open(calls)))
    }))
  await run("apiKey", (calls) =>
    Effect.gen(function*() {
      assert.equal((yield* calls.status).state, "off")
      const refused = yield* Effect.result(calls.turnOn)
      assert.ok(Result.isFailure(refused) && /paid API key/.test(refused.failure.message))
      assert.ok(Result.isFailure(yield* open(calls)))
    }))
  await run("", (calls) =>
    Effect.gen(function*() {
      assert.deepEqual(yield* calls.turnOn, { url: "https://auth.test", code: "AB-12" })
      while ((yield* calls.status).state !== "ready") yield* Effect.sleep("10 millis")
      assert.equal((yield* calls.status).text, "new@example.com · pro")
    }))
  // On again after a restart, but the user has since moved Codex to a paid key.
  await run("apiKey", (calls) =>
    Effect.gen(function*() {
      while ((yield* calls.status).state !== "failed") yield* Effect.sleep("10 millis")
      const refused = yield* open(calls)
      assert.ok(Result.isFailure(refused) && /not signed in with a ChatGPT plan/.test(refused.failure.message))
    }))
})

test("the door opens for this computer and the owner's own devices, and nobody else", () => {
  const door = allows({ name: "desk.example.ts.net", owner: "me@example.com" })
  const away = { host: "desk.example.ts.net:8448", origin: "https://desk.example.ts.net:8448", person: "me@example.com" }
  assert.ok(door({ host: "localhost:4820", origin: undefined, person: undefined }))
  assert.ok(door({ host: "localhost:4820", origin: "http://localhost:4820", person: undefined }))
  assert.ok(door(away))
  assert.equal(door({ ...away, person: "colleague@example.com" }), false)
  assert.equal(door({ ...away, person: undefined }), false) // tagged devices and public Funnel visitors
  assert.equal(door({ ...away, origin: "https://desk.example.ts.net:8443" }), false) // another app on this computer
  assert.equal(door({ ...away, host: "evil.example.com" }), false)
  assert.equal(door({ host: "localhost:4820", origin: "https://evil.example.com", person: "me@example.com" }), false)
  assert.equal(allows(undefined)(away), false)
})
