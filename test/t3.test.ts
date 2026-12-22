import { NodeHttpClient, NodeServices } from "@effect/platform-node"
import { Effect, Layer, Schema } from "effect"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { existsSync, mkdtempSync, statSync } from "node:fs"
import { mkdir } from "node:fs/promises"
import { createServer, type IncomingMessage } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"

process.env.RELAY_FILE = join(mkdtempSync(join(tmpdir(), "relay-t3-")), "relay.json")
process.env.RELAY_T3 = join(import.meta.dirname, "fake-t3.mjs")

// Stands in for T3 Code's sign-in and tool server.
const body = async (request: IncomingMessage) => { let text = ""; for await (const chunk of request) text += chunk; return text }
let challenge = "", session = 0, revoked = false, toolCalls = 0, mode = "auto"
const ended: Array<string | null> = []
const server = createServer(async (request, response) => {
  const text = await body(request)
  const reply = (status: number, value: unknown, headers = {}) => response.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(value))
  if (request.url === "/oauth/mcp/register") return reply(201, { client_id: "relay-1" })
  if (request.url === "/oauth/mcp/token") {
    const form = new URLSearchParams(text)
    const right = createHash("sha256").update(form.get("code_verifier")!).digest("base64url") === challenge && form.get("code") === "good"
    return right ? reply(200, { access_token: "secret", token_type: "Bearer", expires_in: 100 }) : reply(400, { error: "invalid_grant" })
  }
  if (request.url === "/oauth/mcp/revoke") { ended.push(new URLSearchParams(text).get("token")); return reply(200, {}) }
  if (request.headers.authorization !== "Bearer secret" || revoked) return reply(401, {})
  const { id, method, params } = JSON.parse(text)
  if (method === "initialize") return reply(200, { jsonrpc: "2.0", id, result: {} }, { "mcp-session-id": `s${++session}` })
  if (request.headers["mcp-session-id"] !== `s${session}`) return reply(404, {})
  toolCalls++
  if (params.name === "orchestrator_capabilities") return reply(200, { jsonrpc: "2.0", id, result: { structuredContent: { runtimeMode: mode } } })
  return params.name === "bad"
    ? reply(200, { jsonrpc: "2.0", id, result: { isError: true, content: [{ type: "text", text: "{\"message\":\"Not allowed.\"}" }] } })
    : reply(200, { jsonrpc: "2.0", id, result: { structuredContent: { ok: params.arguments.value } } })
})
await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready))
after(() => server.close())
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
process.env.RELAY_T3_URL = base
const { config } = await import("../src/Config.ts")
const { T3, layer } = await import("../src/T3.ts")
const run = <A, E>(body: (t3: (typeof T3)["Service"]) => Effect.Effect<A, E>) =>
  Effect.runPromise(Effect.flatMap(T3, body).pipe(Effect.provide(layer.pipe(Layer.provide([NodeServices.layer, NodeHttpClient.layerUndici])))))
const Ok = Schema.Struct({ ok: Schema.Number })

test("the sign-in is Relay's own, works once, and survives a restart of either side", async () => {
  await run((t3) =>
    Effect.gen(function*() {
      assert.equal((yield* t3.status).state, "failed")
      yield* Effect.promise(() => mkdir(config.emptyDir, { recursive: true }))
      assert.equal(yield* t3.code("auto"), "CODE")
      assert.equal(yield* t3.code("full-access"), "FULL")
      const start = Effect.map(t3.signIn({ t3: base, relay: "http://localhost:4820" }), (page) => new URL(page).searchParams)
      const page = yield* start
      assert.equal(page.get("redirect_uri"), "http://localhost:4820/t3/back")
      challenge = page.get("code_challenge")!
      assert.equal((yield* Effect.result(t3.signedIn({ code: "good", state: "guess" })))._tag, "Failure")
      assert.equal((yield* Effect.result(t3.signedIn({ code: "good", state: page.get("state")! })))._tag, "Failure") // spent by the guess
      const again = yield* start
      challenge = again.get("code_challenge")!
      yield* t3.signedIn({ code: "good", state: again.get("state")! })
      assert.equal((yield* t3.status).state, "ready")
      assert.equal(statSync(config.t3KeyFile).mode & 0o777, 0o600)

      // T3 Code decides how much Relay may do. Below that the user can switch freely, above it they approve again.
      assert.equal(yield* t3.access, "auto")
      assert.equal(yield* t3.allow("full-access"), false)
      mode = "full-access"
      const more = yield* start
      challenge = more.get("code_challenge")!
      yield* t3.signedIn({ code: "good", state: more.get("state")! })
      assert.deepEqual(ended, ["secret"]) // the old sign-in
      assert.equal(yield* t3.access, "full-access")
      assert.equal(yield* t3.allow("auto"), true)
      assert.equal(yield* t3.access, "auto")
      assert.equal(yield* t3.allow("full-access"), true)
      // Relay may get more for itself than its bots.
      const own = new URL(yield* t3.signIn({ t3: base, relay: "http://localhost:4820", keep: "auto" })).searchParams
      challenge = own.get("code_challenge")!
      yield* t3.signedIn({ code: "good", state: own.get("state")! })
      assert.deepEqual([yield* t3.most, yield* t3.access], ["full-access", "auto"])
      assert.equal(yield* t3.allow("full-access"), true)
    }))
  await run((t3) =>
    Effect.gen(function*() {
      assert.deepEqual(yield* t3.tool("good", { value: 1 }, Ok), { ok: 1 })
      assert.equal(yield* t3.access, "full-access")
      session++ // T3 restarted
      toolCalls = 0
      assert.deepEqual(yield* t3.tool("good", { value: 2 }, Ok), { ok: 2 })
      assert.equal(toolCalls, 1)
      assert.match((yield* Effect.flip(t3.tool("bad", {}, Ok))).message, /Not allowed/)
      revoked = true
      assert.equal((yield* Effect.flip(t3.tool("good", { value: 3 }, Ok))).why, "signin")
      assert.equal((yield* t3.status).state, "failed")
      assert.equal(existsSync(config.t3KeyFile), true) // it may have been another T3 Code on that port
      revoked = false
      assert.deepEqual(yield* t3.tool("good", { value: 4 }, Ok), { ok: 4 })
      assert.equal((yield* t3.status).state, "ready")
      yield* t3.signOut
      assert.equal(existsSync(config.t3KeyFile), false)
    }))
})
