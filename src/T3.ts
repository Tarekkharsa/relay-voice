/**
 * Relay's own sign-in to T3 Code, and the tools that come with it (MCP). It is separate from every other
 * sign-in: the user picks how much it may do on T3's own page, it ends after 30 days, and T3 can revoke it.
 */
import { Clock, Context, Effect, FileSystem, Layer, Option, Ref, Schema, Semaphore } from "effect"
import { HttpClient, HttpClientRequest, type HttpClientResponse } from "effect/http"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { createHash, randomBytes } from "node:crypto"
import { config } from "./Config.ts"
import { Access } from "./Domain.ts"
import type { Status } from "./Status.ts"

export class T3Error extends Schema.TaggedError<T3Error>()("T3Error", {
  message: Schema.String,
  /** `signin` means only the user can fix it, by connecting again. */
  why: Schema.Literals(["signin", "offline", "refused"])
}) {}

export class T3 extends Context.Service<T3, {
  readonly status: Effect.Effect<Status>
  /** The most that T3 Code allows Relay. */
  readonly most: Effect.Effect<Access, T3Error>
  /** What Relay's bots may do. */
  readonly access: Effect.Effect<Access>
  /** Change that. The answer is false when T3 Code never allowed this much, and the user has to approve it there first. */
  readonly allow: (wanted: Access) => Effect.Effect<boolean, T3Error>
  /** The page where the user approves Relay. `t3` and `relay` are the addresses the user's browser can open. */
  /** With `keep`, more access is only for Relay itself, and the bots stay at that level. */
  readonly signIn: (at: { readonly t3: string; readonly relay: string; readonly keep?: Access | undefined }) => Effect.Effect<string, T3Error>
  /** A code for that page, good once and for ten minutes, or nothing. The user still approves there. */
  readonly code: (wanted: Access) => Effect.Effect<string | undefined>
  /** T3 sends the browser back here after the user approved. */
  readonly signedIn: (back: { readonly code: string; readonly state: string }) => Effect.Effect<void, T3Error>
  readonly signOut: Effect.Effect<void>
  readonly tool: <S extends Schema.ConstraintCodec<unknown, unknown, never, never>>(
    name: string,
    args: Record<string, unknown>,
    answer: S
  ) => Effect.Effect<S["Type"], T3Error>
}>()("relay/T3") {}

const Key = Schema.Struct({
  base: Schema.String,
  clientId: Schema.String,
  token: Schema.String,
  until: Schema.Number,
  /** The most this key may do, as the user approved it, and what the user wants to use of that. */
  most: Schema.optionalKey(Access),
  access: Schema.optionalKey(Access)
})
const Allowed = Schema.Struct({ runtimeMode: Access })
const rank = (access: Access) => Access.literals.indexOf(access)
const Code = Schema.fromJsonString(Schema.Struct({ credential: Schema.String }))
const KeyJson = Schema.fromJsonString(Key)
const Registered = Schema.fromJsonString(Schema.Struct({ client_id: Schema.String }))
const Token = Schema.fromJsonString(Schema.Struct({ access_token: Schema.String, expires_in: Schema.Number, scope: Schema.optional(Schema.String) }))
const Failure = Schema.fromJsonString(Schema.Struct({ message: Schema.String }))
const Reply = Schema.fromJsonString(Schema.Struct({
  result: Schema.optional(Schema.Struct({
    structuredContent: Schema.optional(Schema.Unknown),
    isError: Schema.optional(Schema.Boolean),
    content: Schema.optional(Schema.Array(Schema.Struct({ type: Schema.String, text: Schema.optional(Schema.String) })))
  })),
  error: Schema.optional(Schema.Struct({ message: Schema.String }))
}))

const offline = new T3Error({ why: "offline", message: `T3 Code did not answer on port ${new URL(config.t3Url).port || 80}. Open T3 Code, then try again.` })
const strange = new T3Error({ why: "refused", message: "T3 Code answered in a format Relay does not know." })
const signInAgain = new T3Error({ why: "signin", message: "T3 Code does not know Relay any more. Connect it again." })

const make = Effect.gen(function*() {
  const http = yield* HttpClient.HttpClient
  const files = yield* FileSystem.FileSystem
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

  // The key lives in its own private file, so it never travels with contacts and messages.
  const key = yield* Ref.make(
    yield* files.readFileString(config.t3KeyFile).pipe(Effect.flatMap(Schema.decodeEffect(KeyJson)), Effect.option)
  )
  const keep = Effect.fnUntraced(function*(now: typeof Key.Type) {
    const text = yield* Effect.orDie(Schema.encodeEffect(KeyJson)(now))
    yield* files.writeFileString(config.t3KeyFile, text, { mode: 0o600 }).pipe(
      Effect.mapError(() => new T3Error({ why: "refused", message: "Relay could not save its sign-in." }))
    )
    yield* Ref.set(key, Option.some(now))
  })
  const forget = Ref.set(key, Option.none()).pipe(Effect.andThen(files.remove(config.t3KeyFile)), Effect.ignore)
  const asked = yield* Ref.make<Option.Option<{ base: string; back: string; clientId: string; secret: string; state: string; keep: Access | undefined }>>(Option.none())

  const send = (request: HttpClientRequest.HttpClientRequest, patience: `${number} seconds` = "15 seconds") =>
    http.execute(request).pipe(
      Effect.flatMap((response) => Effect.map(response.text, (text) => ({ response, text }))),
      Effect.timeout(patience),
      Effect.mapError(() => offline)
    )
  const read = <S extends Schema.ConstraintCodec<unknown, string, never, never>>(schema: S) => ({ response, text }: { response: HttpClientResponse.HttpClientResponse; text: string }) =>
    response.status >= 400
      ? Effect.fail(new T3Error({ why: "refused", message: `T3 Code refused the sign-in (${response.status}). Try again.` }))
      : Schema.decodeEffect(schema)(text).pipe(Effect.mapError(() => strange))

  // --------------------------------------------------------------------------------------- sign-in
  const signIn = Effect.fn("T3.signIn")(function*(at: Parameters<T3["Service"]["signIn"]>[0]) {
    const back = `${at.relay}/t3/back`
    const { client_id } = yield* send(HttpClientRequest.post(`${at.t3}/oauth/mcp/register`).pipe(
      HttpClientRequest.bodyJsonUnsafe({
        client_name: "Relay",
        redirect_uris: [back],
        grant_types: ["authorization_code"],
        response_types: ["code"],
        token_endpoint_auth_method: "none"
      })
    )).pipe(Effect.flatMap(read(Registered)))
    const secret = randomBytes(48).toString("base64url"), state = randomBytes(24).toString("base64url")
    yield* Ref.set(asked, Option.some({ base: at.t3, back, clientId: client_id, secret, state, keep: at.keep }))
    return `${at.t3}/oauth/mcp/authorize?${new URLSearchParams({
      response_type: "code",
      client_id,
      redirect_uri: back,
      code_challenge: createHash("sha256").update(secret).digest("base64url"),
      code_challenge_method: "S256",
      state,
      scope: "orchestration:read orchestration:operate",
      resource: `${at.t3}/mcp`
    })}`
  })

  const signedIn = Effect.fn("T3.signedIn")(function*(back: { readonly code: string; readonly state: string }) {
    // Used once. A page that guesses, or repeats an old address, finds nothing here.
    const mine = yield* Ref.getAndSet(asked, Option.none())
    if (Option.isNone(mine) || mine.value.state !== back.state) {
      return yield* new T3Error({ why: "signin", message: "That sign-in was not started here. Press Connect again." })
    }
    const { base, clientId, keep: level, secret } = mine.value
    const token = yield* send(HttpClientRequest.post(`${base}/oauth/mcp/token`).pipe(
      HttpClientRequest.bodyUrlParams({
        grant_type: "authorization_code",
        code: back.code,
        redirect_uri: mine.value.back,
        client_id: clientId,
        code_verifier: secret,
        resource: `${base}/mcp`
      })
    )).pipe(Effect.flatMap(read(Token)))
    if (token.scope !== undefined && !token.scope.includes("operate")) {
      return yield* new T3Error({ why: "signin", message: "“Read only” lets bots look but not work. Connect again and choose “Auto”." })
    }
    const fresh = { base, clientId, token: token.access_token, until: (yield* Clock.currentTimeMillis) + token.expires_in * 1000, ...(level === undefined ? {} : { access: level }) }
    const old = yield* Ref.get(key)
    yield* keep(fresh)
    yield* Ref.set(session, undefined)
    yield* Ref.set(refused, false)
    yield* learn.pipe(Effect.ignore)
    yield* revoke(old)
  })

  /** So T3 Code never keeps a sign-in that Relay does not use any more. */
  const revoke = (old: Option.Option<typeof Key.Type>) =>
    Option.isNone(old) ? Effect.void : send(HttpClientRequest.post(`${old.value.base}/oauth/mcp/revoke`).pipe(
      HttpClientRequest.bodyUrlParams({ token: old.value.token, client_id: old.value.clientId })
    )).pipe(Effect.ignore)
  const signOut = Effect.flatMap(Ref.get(key), revoke).pipe(Effect.andThen(forget))

  // ----------------------------------------------------------------------------------------- tools
  const session = yield* Ref.make<string | undefined>(undefined)
  /** T3 Code said no to the key. That can also be another T3 Code on the same port, so the key is kept and tried again. */
  const refused = yield* Ref.make(false)
  const opening = yield* Semaphore.make(1)
  let serial = 0

  const rpc = Effect.fnUntraced(function*(method: string, params: unknown, id: string | undefined) {
    const now = yield* Ref.get(key)
    if (Option.isNone(now)) return yield* new T3Error({ why: "signin", message: "Connect T3 Code first." })
    // Always the address on this computer, whichever one the user signed in through, so bots work without a network.
    const answer = yield* send(HttpClientRequest.post(`${config.t3Url}/mcp`).pipe(
      HttpClientRequest.setHeaders({ accept: "application/json, text/event-stream", ...(id === undefined ? {} : { "mcp-session-id": id }) }),
      HttpClientRequest.bearerToken(now.value.token),
      HttpClientRequest.bodyJsonUnsafe({ jsonrpc: "2.0", id: ++serial, method, params })
    ), "60 seconds")
    if (answer.response.status === 401) {
      yield* Ref.set(refused, true)
      yield* Ref.set(session, undefined)
      return yield* signInAgain
    }
    yield* Ref.set(refused, false)
    return answer
  })
  const open = Effect.gen(function*() {
    const known = yield* Ref.get(session)
    if (known !== undefined) return known
    const { response } = yield* rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "relay", version: "0.1" }
    }, undefined)
    const id = response.headers["mcp-session-id"]
    if (id === undefined) return yield* offline
    yield* Ref.set(session, id)
    return id
  }).pipe(opening.withPermits(1))

  yield* Effect.flatMap(Ref.get(refused), (no) => no ? Effect.ignore(open) : Effect.void).pipe(Effect.delay("30 seconds"), Effect.forever, Effect.forkScoped)

  const tool: T3["Service"]["tool"] = Effect.fnUntraced(function*(name, args, schema) {
    let id = yield* open
    let answer = yield* rpc("tools/call", { name, arguments: args }, id)
    if (answer.response.status === 404) {
      // T3 restarted and does not know this session. It did nothing yet, so asking once more is safe.
      yield* Ref.update(session, (now) => now === id ? undefined : now)
      id = yield* open
      answer = yield* rpc("tools/call", { name, arguments: args }, id)
    }
    const text = answer.text.startsWith("{") ? answer.text : answer.text.split("\n").findLast((line) => line.startsWith("data:"))?.slice(5) ?? ""
    const { error, result } = yield* Schema.decodeEffect(Reply)(text).pipe(Effect.mapError(() => strange))
    if (error !== undefined) return yield* new T3Error({ why: "refused", message: `T3 Code: ${error.message.slice(0, 200)}` })
    if (result?.isError) {
      const words = result.content?.[0]?.text ?? ""
      const said = Schema.decodeOption(Failure)(words)
      return yield* new T3Error({ why: "refused", message: `T3 Code: ${(Option.isSome(said) ? said.value.message : words).slice(0, 300)}` })
    }
    return yield* Schema.decodeUnknownEffect(schema)(result?.structuredContent).pipe(Effect.mapError(() => strange))
  })

  /** T3 Code knows what the user approved. A key from an older Relay does not say it. */
  const learn = Effect.gen(function*() {
    const { runtimeMode } = yield* tool("orchestrator_capabilities", {}, Allowed).pipe(
      Effect.catchIf((e) => e.why === "refused", () => Effect.succeed({ runtimeMode: "auto" as const })) // an older T3 Code
    )
    const now = yield* Ref.get(key)
    if (Option.isSome(now)) yield* keep({ ...now.value, most: runtimeMode })
    return runtimeMode
  })
  const most = Effect.flatMap(Ref.get(key), (now) =>
    Option.isSome(now) && now.value.most !== undefined ? Effect.succeed(now.value.most) : learn)

  return T3.of({
    signIn,
    most,
    access: Effect.gen(function*() {
      const now = yield* Ref.get(key)
      const limit = Option.isNone(now) ? "auto" : yield* Effect.orElseSucceed(most, () => "auto" as const)
      const wanted = Option.isNone(now) ? limit : now.value.access ?? limit
      return rank(wanted) < rank(limit) ? wanted : limit
    }),
    allow: Effect.fn("T3.allow")(function*(wanted) {
      if (rank(yield* most) < rank(wanted)) return false
      const now = yield* Ref.get(key)
      if (Option.isSome(now)) yield* keep({ ...now.value, access: wanted })
      return true
    }),
    code: (wanted) => spawner.string(ChildProcess.make(config.t3, [
      "auth", "pairing", "create", "--label", "Relay", "--ttl", "10m", "--json",
      // T3 Code offers "Full access" only to a code that may do all four.
      ...["orchestration:read", "orchestration:operate", ...(wanted === "full-access" ? ["settings:write", "source-control:write"] : [])].flatMap((scope) => ["--scope", scope])
    ], { cwd: config.emptyDir })).pipe(
      Effect.timeout("10 seconds"),
      Effect.flatMap(Schema.decodeEffect(Code)),
      Effect.map(({ credential }) => credential),
      Effect.catch((error) => Effect.as(Effect.logWarning(`${config.t3} made no sign-in code: ${String(error).slice(0, 300)}`), undefined))
    ),
    signedIn,
    signOut,
    tool,
    status: Effect.gen(function*() {
      const now = yield* Ref.get(key)
      return Option.isSome(now) && !(yield* Ref.get(refused)) && now.value.until > (yield* Clock.currentTimeMillis)
        ? { state: "ready", text: "T3 Code · connected" }
        : { state: "failed", text: "T3 Code is not connected" }
    })
  })
})

export const layer = Layer.effect(T3, make)
