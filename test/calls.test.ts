import { NodeHttpClient, NodeServices } from "@effect/platform-node"
import { Effect, FileSystem, Layer, Result, type Scope } from "effect"
import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs"
import { type AddressInfo, connect, createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { fakeOpenAi, goodKey } from "./fake-openai.ts"

process.env.RELAY_CODEX = join(import.meta.dirname, "fake-codex.mjs")
process.env.OPENAI_API_KEY = "paid-key"
const openai = await fakeOpenAi()
after(openai.close)
process.env.RELAY_OPENAI_URL = openai.url
process.env.RELAY_FILE = join(mkdtempSync(join(tmpdir(), "relay-calls-")), "relay.json")
// Settings are read once, when the modules load.
const { allows } = await import("../src/Door.ts")
const { ownerIn, peerOf } = await import("../src/Peer.ts")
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
    }).pipe(Effect.scoped, Effect.provide(Calls.layer.pipe(Layer.provideMerge(Store.layer), Layer.provideMerge(NodeServices.layer), Layer.provide(NodeHttpClient.layerUndici))))
  )
}
const request = { offer: "offer", prompt: "", greeting: "Greet them.", voice: "am_michael", history: [] }
const dial = <A>(offer: string, body: (call: import("../src/Calls.ts").Call) => Effect.Effect<A>) =>
  run("chatgpt", (calls) =>
    Effect.gen(function*() {
      const account = "me@example.com · plus"
      yield* calls.turnOff
      assert.deepEqual(yield* calls.turnOn("chatgpt"), { account }) // the user sees who pays first
      assert.deepEqual(yield* calls.turnOn("chatgpt", { account: "other@example.com" }), { account })
      assert.equal((yield* calls.status).way, undefined)
      assert.deepEqual(yield* calls.turnOn("chatgpt", { account }), {})
      assert.deepEqual(yield* calls.status, { way: "chatgpt", state: "ready", text: "me@example.com · plus" })
      return yield* Effect.result(Effect.flatMap(calls.open({ ...request, offer }), body))
    }))

test("a ChatGPT call connects, passes words on, and never sees a paid API key", async () => {
  const result = await dial("offer", (call) =>
    Effect.gen(function*() {
      assert.equal(call.answer, "answer to offer")
      yield* call.note("hi")
      assert.deepEqual(yield* call.next, { type: "line", from: "you", text: "Hi. Bye." })
      assert.deepEqual(yield* call.next, { type: "line", from: "bot", text: "developer [Relay] hi undefined" })
      yield* call.note("handover")
      assert.deepEqual(yield* call.next, { type: "asked", text: "Hi. Bye. Fix it" })
      const heard = Effect.gen(function*() {
        while (true) {
          const news = yield* call.next
          if (news.type !== "words") return news
        }
      })
      yield* call.note("early")
      assert.deepEqual(yield* heard, { type: "line", from: "you", text: "I need you to settle that one." })
      assert.deepEqual(yield* heard, { type: "asked", text: "I need you to settle that one." })
      yield* call.note("handover")
      assert.deepEqual(yield* heard, { type: "asked", text: "Fix it" })
      yield* call.note("slow") // the sentence ends after Relay stopped waiting for it
      assert.deepEqual(yield* heard, { type: "asked", text: "Look it" })
      assert.deepEqual(yield* heard, { type: "line", from: "you", text: "Look it up. Quickly." })
      yield* call.note("handover")
      assert.deepEqual(yield* heard, { type: "asked", text: "up. Quickly. Fix it" })
      yield* call.note("handover")
      assert.deepEqual(yield* heard, { type: "asked", text: "" })
      yield* call.note("tool")
      assert.match(JSON.stringify(yield* call.next), /tried to use a tool, so Relay ended/)
    }))
  assert.ok(Result.isSuccess(result))
})
test("a refused call explains why", async () => {
  const result = await dial("limit", () => Effect.void)
  assert.ok(Result.isFailure(result) && result.failure.message === "ChatGPT voice: usage limit reached")
})

test("live voice is the user's choice, and spends nothing but a ChatGPT plan", async () => {
  const open = (calls: (typeof Calls.Calls)["Service"]) => Effect.result(calls.open(request))
  await run("chatgpt", (calls) =>
    Effect.gen(function*() {
      yield* calls.turnOn("chatgpt", { account: "me@example.com · plus" })
      yield* calls.turnOff
      assert.equal((yield* calls.status).state, "off")
      assert.ok(Result.isFailure(yield* open(calls)))
    }))
  await run("apiKey", (calls) =>
    Effect.gen(function*() {
      assert.equal((yield* calls.status).state, "off")
      const refused = yield* Effect.result(calls.turnOn("chatgpt"))
      assert.ok(Result.isFailure(refused) && /paid API key/.test(refused.failure.message))
      assert.ok(Result.isFailure(yield* open(calls)))
    }))
  await run("", (calls) =>
    Effect.gen(function*() {
      assert.deepEqual(yield* calls.turnOn("chatgpt"), { url: "https://auth.test", code: "AB-12" })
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

test("an OpenAI key is checked, kept in its own private file, and used only when chosen", () =>
  run("chatgpt", (calls) =>
    Effect.gen(function*() {
      const file = config.openAiKeyFile
      yield* calls.turnOff
      for (const [key, why] of [["hello", /not an OpenAI API key/], ["sk-ant-0123456789abcdefgh", /T3 Code instead/], ["sk-admin-0123456789abcdef", /whole organization/], ["sk-wrong-0123456789abcdef", /does not accept/], [undefined, /Add your OpenAI key/]] as const) {
        const refused = yield* Effect.result(calls.turnOn("openai", key === undefined ? {} : { key }))
        assert.ok(Result.isFailure(refused) && why.test(refused.failure.message))
      }
      assert.deepEqual(openai.asked, ["GET /models/gpt-live-1.2 sk-wrong-0123456789abcdef"]) // nothing else left this computer
      assert.equal(existsSync(file), false)

      yield* calls.turnOn("openai", { key: ` ${goodKey}\n` })
      assert.deepEqual(yield* calls.status, { way: "openai", state: "ready", text: `your key ending in ${goodKey.slice(-4)}` })
      assert.equal(readFileSync(file, "utf8"), goodKey)
      assert.equal(statSync(file).mode & 0o777, 0o600)
      assert.equal(readFileSync(config.savedFile, "utf8").includes(goodKey), false)

      yield* calls.turnOff
      assert.equal(yield* calls.key, goodKey.slice(-4)) // kept, so the user can switch back
      yield* calls.turnOn("openai")
      yield* calls.forgetKey
      assert.equal((yield* calls.status).state, "off")
      assert.equal(existsSync(file), false)
    })))

test("an OpenAI call turns loose words into lines, hands work over, and ends at OpenAI too", () =>
  run("chatgpt", (calls) =>
    Effect.gen(function*() {
      yield* calls.turnOn("openai", { key: goodKey })
      yield* Effect.scoped(Effect.gen(function*() {
        const call = yield* calls.open({ ...request, history: [{ from: "you", text: "Hi" }, { from: "bot", text: "Hello" }] })
        assert.equal(call.answer, "answer to offer")
        const { session } = openai.created.at(-1)
        assert.deepEqual([session.audio.output.voice, session.delegation.type, session.store], ["meridian", "client", false])
        assert.deepEqual(session.input.map((m: any) => [m.role, m.content[0].type]), [["user", "input_text"], ["assistant", "output_text"], ["developer", "input_text"]])
        const lines = Effect.gen(function*() {
          while (true) {
            const news = yield* call.next
            if (news.type !== "words") return news
          }
        })
        // The bot answers after a pause, so the user's words are one line. The last word comes after the handover.
        openai.send({ type: "session.input_transcript.delta", delta: " Check the", start_ms: 0, end_ms: 400 })
        openai.send({ type: "session.delegation.created", delegation: { id: "job", target: "client" } })
        openai.send({ type: "session.input_transcript.delta", delta: " weather.", start_ms: 400, end_ms: 800 })
        assert.deepEqual(yield* lines, { type: "line", from: "you", text: "Check the weather." })
        assert.deepEqual(yield* lines, { type: "asked", id: "job", text: "Check the weather." })
        openai.send({ type: "session.output_transcript.delta", delta: "On it.", start_ms: 900, end_ms: 1200 })
        assert.deepEqual(yield* lines, { type: "line", from: "bot", text: "On it." })
        // A second handover whose words arrive late: Relay waits for them, and never repeats the first request.
        openai.send({ type: "session.delegation.created", delegation: { id: "late", target: "client" } })
        const sound = setInterval(() => openai.send({ type: "session.output_audio.delta", delta: "" }), 50)
        setTimeout(() => openai.send({ type: "session.input_transcript.delta", delta: " Stop that.", start_ms: 5000, end_ms: 5400 }), 900)
        assert.deepEqual(yield* lines, { type: "line", from: "you", text: "Stop that." }) // also while sound keeps coming
        assert.deepEqual(yield* lines, { type: "asked", id: "late", text: "Stop that." })
        clearInterval(sound)
        openai.send({ type: "session.delegation.created", delegation: { id: "empty", target: "client" } })
        assert.deepEqual(yield* lines, { type: "asked", id: "empty", text: "" })
        openai.send({ type: "error", error: { message: "No access." } })
        assert.deepEqual(yield* lines, { type: "fault", text: "OpenAI: No access." })
        yield* call.say("Sunny.", "job")
        yield* call.note("Quiet.")
        while (openai.heard.length < 2) yield* Effect.sleep("5 millis")
        assert.deepEqual(openai.heard.map(({ type, delegation_id, content }) => [type, delegation_id, content]), [
          ["session.commentary.append", "job", "Sunny."],
          ["session.thinking.append", null, "Quiet."]
        ])
      }))
      assert.equal(openai.heard.at(-1).type, "session.close")

      const refused = yield* Effect.result(Effect.scoped(calls.open({ ...request, offer: "poor" })))
      assert.ok(Result.isFailure(refused) && refused.failure.message === "OpenAI: You have no credit left.")
    })))

test("the door opens for this computer and the owner's own devices, and nobody else", () => {
  const door = allows({ name: "desk.example.ts.net", owner: "me@example.com" })
  const away = { host: "desk.example.ts.net:8448", origin: "https://desk.example.ts.net:8448", person: "me@example.com", peer: "system" } as const
  const mine = { host: "localhost:4820", origin: undefined, person: undefined, peer: "user" } as const
  assert.ok(door(mine))
  assert.ok(door({ ...mine, origin: "http://localhost:4820" }))
  assert.ok(door(away))
  assert.equal(door({ ...away, person: "colleague@example.com" }), false)
  assert.equal(door({ ...away, person: undefined }), false) // tagged devices and public Funnel visitors
  assert.equal(door({ ...away, origin: "https://desk.example.ts.net:8443" }), false) // another app on this computer
  assert.equal(door({ ...away, host: "evil.example.com" }), false)
  assert.equal(door({ ...mine, origin: "https://evil.example.com", person: "me@example.com" }), false)
  assert.equal(allows(undefined)(away), false)
  // Another account on a shared computer, also when it pretends to be Tailscale.
  for (const knock of [mine, away]) assert.equal(door({ ...knock, peer: "other" }), false)
  assert.equal(door({ ...mine, peer: "unknown" }), false)
})

test("the system knows whose connection it is", async () => {
  const row = (from: string, to: string, state: string, uid: number) => `   0: 0100007F:${from} 0100007F:${to} ${state} 00000000:00000000 00:00000000 00000000  ${uid}        0 1`
  const table = ["sl local_address", row("12D4", "9C40", "01", 1000), row("9C40", "12D4", "01", 1000)].join("\n")
  assert.equal(ownerIn(table, 0x9c40, 0x12d4, 1000), "user")
  assert.equal(ownerIn(table, 0x9c40, 0x12d4, 1001), "other")
  assert.equal(ownerIn(table, 0x9c41, 0x12d4, 1000), undefined)
  assert.equal(ownerIn(row("9C40", "12D4", "01", 0), 0x9c40, 0x12d4, 1000), "system")
  assert.equal(ownerIn(row("9C40", "12D4", "06", 0), 0x9c40, 0x12d4, 1000), "other") // already closed
  // And for real, on this system.
  const server = createServer()
  const peer = new Promise<string>((done) => server.on("connection", (socket) => peerOf(socket).then(done)))
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready))
  const client = connect((server.address() as AddressInfo).port, "127.0.0.1")
  assert.equal(await peer, "user")
  client.destroy()
  server.close()
})
