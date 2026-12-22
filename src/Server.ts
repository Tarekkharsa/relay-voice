/** Thin HTTP edge: decode, call Relay, encode. Listens on this computer only; `Door` decides who may come in. */
import { NodeHttpServer } from "@effect/platform-node"
import { Clock, Effect, Layer, Ref, Schema, Stream } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse, HttpStaticServer } from "effect/http"
import { HttpApiBuilder } from "effect/http-api"
import { createServer, type IncomingMessage } from "node:http"
import { join } from "node:path"
import { renderSVG } from "uqr"
import { Api, type GoOn, Refused } from "./Api.ts"
import { Away } from "./Away.ts"
import { Bots } from "./Bots.ts"
import { BotTools } from "./BotTools.ts"
import { Calls } from "./Calls.ts"
import { config } from "./Config.ts"
import { CallEvent, TurnEvent } from "./Domain.ts"
import { Door } from "./Door.ts"
import { Ears } from "./Ears.ts"
import { Integrations } from "./Integrations.ts"
import { Journal } from "./Journal.ts"
import { Mornings } from "./Mornings.ts"
import { Needs } from "./Needs.ts"
import { peerOf } from "./Peer.ts"
import { aloud } from "./People.ts"
import { Plug } from "./Plug.ts"
import { Relay, type Said } from "./Relay.ts"
import { T3 } from "./T3.ts"
import { Update } from "./Update.ts"
import { Voice } from "./Voice.ts"
import { paces, pickSpeed, pickVoice, voices } from "./Voices.ts"

const refuse = (error: { readonly message: string }) => new Refused({ message: error.message })

const isHere = (host: string) => /^(localhost|127\.0\.0\.1)(:|$)/.test(host)

const Handlers = HttpApiBuilder.group(Api, "relay", Effect.fn(function*(handlers) {
  const relay = yield* Relay
  const ears = yield* Ears
  const voice = yield* Voice
  const calls = yield* Calls
  const t3 = yield* T3
  const away = yield* Away
  const needs = yield* Needs
  const journal = yield* Journal
  const morning = yield* Mornings
  const update = yield* Update
  const integrations = yield* Integrations
  const bots = yield* Bots
  // What a bot wants comes first, because the user talks with it right now.
  const waiting = Effect.zipWith(needs.all, Effect.all([bots.waiting, morning.brief]), (all, [wanted, brief]) => [...wanted, ...all, ...(brief === undefined ? [] : [brief])])
  const goOn = yield* Ref.make<{ readonly step: typeof GoOn.Type; readonly until: number } | undefined>(undefined)
  return handlers.handleAll({
    snapshot: () =>
      Effect.gen(function*() {
        const { contacts, messages } = yield* relay.saved
        const key = yield* calls.key
        const next = yield* Ref.get(goOn), newer = yield* update.newer
        return {
          contacts,
          talk: Object.fromEntries(contacts.map(({ id }) => [id, messages.filter((m) => m.contactId === id).slice(-16)])),
          voices: voices.map((v) => ({ ...v })),
          paces: paces.map(({ label, upTo }) => ({ label, upTo })),
          ears: yield* ears.status,
          voice: yield* voice.status,
          calls: yield* calls.status,
          ...(key === undefined ? {} : { key }),
          busy: yield* relay.busy,
          needs: yield* waiting,
          computers: yield* needs.computers,
          morning: yield* morning.settings,
          ...(newer === undefined ? {} : { update: newer }),
          t3: { ...(yield* t3.status), access: yield* t3.access },
          version: config.version,
          ...(next === undefined || next.until < (yield* Clock.currentTimeMillis) ? {} : { goOn: next.step })
        }
      }),
    change: ({ params, payload }) => relay.change(params.id, payload).pipe(Effect.mapError(refuse)),
    remove: ({ params }) => relay.remove(params.id).pipe(Effect.mapError(refuse)),
    stop: ({ params }) => relay.stop(params.id).pipe(Effect.mapError(refuse)),
    answer: Effect.fn(function*({ payload }) {
      if (payload.id.startsWith("bots:")) return yield* Effect.asVoid(relay.decide(payload.id, payload.answer === "yes")).pipe(Effect.mapError(refuse))
      const about = (yield* needs.all).find(({ id }) => id === payload.id)?.title
      yield* needs.answer(payload.id, payload.answer).pipe(Effect.mapError(refuse))
      yield* journal.note("thread", "You answered a thread", about === undefined ? {} : { about })
    }),
    integrations: () => integrations.all.pipe(Effect.mapError(refuse)),
    integrate: Effect.fn(function*({ params, payload: { reach } }) {
      const done = yield* integrations.change(params.id, reach).pipe(Effect.mapError(refuse))
      if (done) yield* journal.note("relay", `You turned ${reach === "off" ? "off" : "on"} a tool`, { about: `${params.id.replace("server:", "")}${reach === "look" ? " (look only)" : ""}` })
      return { done }
    }),
    getScreen: () => integrations.install.pipe(Effect.mapError(refuse)),
    dropScreen: () => integrations.remove.pipe(Effect.mapError(refuse)),
    journal: () => Effect.zipWith(journal.all, bots.undoable, (entries, changes) =>
      entries.map(({ change, ...entry }) => change !== undefined && changes.some(({ id }) => id === change) ? { ...entry, change } : entry)),
    undo: ({ params }) => Effect.asVoid(bots.make({ type: "undo", id: params.id })).pipe(Effect.mapError(refuse)),
    trouble: ({ payload }) => journal.note("problem", payload.text),
    update: () => Effect.andThen(journal.note("relay", "You started an update"), update.install).pipe(Effect.mapError(refuse)),
    morning: ({ payload }) => morning.change(payload).pipe(Effect.mapError(refuse)),
    brief: () => morning.now.pipe(Effect.mapError(refuse)),
    connect: Effect.fn(function*({ payload: { access, inBrowser, tools }, request }) {
      if (tools === true && (yield* t3.most.pipe(Effect.orElseSucceed(() => undefined))) === "full-access") return yield* Effect.as(integrations.goOn, {})
      const keep = tools === true ? yield* t3.access : undefined
      if (access !== undefined && (yield* t3.status).state === "ready" && (yield* t3.allow(access).pipe(Effect.mapError(refuse)))) return {}
      if (inBrowser === true) return { browser: true }
      // T3 sends the browser back to where it is now. "localhost" does not prove the browser is on this computer:
      // T3 Code and ssh can forward the port to a laptop, which may run a T3 Code of its own. So the address that
      // means this computer everywhere comes first.
      const host = request.headers.host ?? ""
      const shared = yield* away.addressOf(Number(new URL(config.t3Url).port))
      const addresses = [...(shared === undefined ? [] : [shared]), ...(isHere(host) ? [config.t3Url] : [])]
      if (addresses.length === 0) {
        return yield* new Refused({ message: `T3 Code has no address this device can open. Do this step once on the computer where Relay runs, at http://localhost:${config.port}.` })
      }
      const url = yield* Effect.firstSuccessOf(
        addresses.map((address) => t3.signIn({ t3: address, relay: `${isHere(host) ? "http" : "https"}://${host}`, keep }))
      ).pipe(Effect.mapError(refuse))
      // The user picks the access on T3 Code's page. A code for less would make "Full access" fail there.
      const code = yield* t3.code(access ?? "full-access")
      return { url, ...(code === undefined ? {} : { code }) }
    }),
    disconnect: () => t3.signOut,
    later: ({ payload }) => Effect.flatMap(Clock.currentTimeMillis, (now) => Ref.set(goOn, { step: payload, until: now + 60_000 })),
    wentOn: () => Ref.set(goOn, undefined),
    liveOn: ({ payload: { way, ...choice } }) => calls.turnOn(way, choice).pipe(Effect.mapError(refuse)),
    liveOff: () => calls.turnOff.pipe(Effect.mapError(refuse)),
    forgetKey: () => calls.forgetKey.pipe(Effect.mapError(refuse)),
    invited: ({ params }) => Effect.map(relay.invited(params.id), (known) => ({ known })),
    unshare: () => away.unshare,
    phone: () => away.share.pipe(Effect.map((url) => ({ url, code: renderSVG(url, { border: 2 }) })), Effect.mapError(refuse))
  })
}))

/** Live news, one JSON object per line. Closing the request stops whatever is sending it. */
const newsOf = <S extends Schema.ConstraintCodec<unknown, unknown, never, never>>(schema: S) => {
  const encode = Schema.encodeEffect(Schema.fromJsonString(schema))
  return (events: Stream.Stream<S["Type"]>) =>
    HttpServerResponse.stream(
      events.pipe(
        Stream.mapEffect((event) => Effect.orDie(encode(event))),
        Stream.map((line) => line + "\n"),
        Stream.encodeText
      ),
      { contentType: "application/x-ndjson", headers: { "cache-control": "no-store" } }
    )
}
const turnNews = newsOf(TurnEvent)
const callNews = newsOf(CallEvent)

/** What the user talks about: a Call button's id, or a thread that waits for them. */
const From = Schema.Struct({ from: Schema.optional(Schema.String) })
const Live = HttpRouter.use(Effect.fnUntraced(function*(router) {
  const relay = yield* Relay
  const contactId = Effect.map(HttpRouter.schemaPathParams(Schema.Struct({ id: Schema.String })), ({ id }) => id)
  /** Hold to talk, or one typed message. */
  yield* router.add("POST", "/api/contacts/:id/turn", Effect.gen(function*() {
    const id = yield* contactId
    const { from } = yield* HttpRouter.schemaParams(From)
    const request = yield* HttpServerRequest.HttpServerRequest
    const said: Said = request.headers["content-type"] === "audio/wav"
      ? { audio: new Uint8Array(yield* request.arrayBuffer) }
      : { text: yield* request.text }
    return turnNews(relay.turn(id, said, from))
  }))
  /** A live call. The body is the browser's WebRTC offer, and closing the request hangs up. */
  yield* router.add("POST", "/api/contacts/:id/call", Effect.gen(function*() {
    const id = yield* contactId
    const { from } = yield* HttpRouter.schemaParams(From)
    return callNews(relay.call(id, yield* (yield* HttpServerRequest.HttpServerRequest).text, from))
  }))
}))

/** T3 sends the browser here after the user approved Relay, or did not. */
const Back = HttpRouter.use(Effect.fnUntraced(function*(router) {
  const t3 = yield* T3
  const integrations = yield* Integrations
  yield* router.add("GET", "/t3/back", Effect.gen(function*() {
    const back = yield* HttpRouter.schemaParams(Schema.Struct({ code: Schema.optional(Schema.String), state: Schema.optional(Schema.String) }))
    const problem = back.code === undefined || back.state === undefined
      ? "T3 Code was not connected."
      : yield* t3.signedIn({ code: back.code, state: back.state }).pipe(Effect.andThen(integrations.goOn), Effect.as(""), Effect.catch(({ message }) => Effect.succeed(message)))
    return HttpServerResponse.redirect(problem === "" ? "/?t3=connected" : `/?problem=${encodeURIComponent(problem)}`)
  }))
}))

/** A voice reads a sample, or what a waiting thread says. */
const Preview = HttpRouter.use(Effect.fnUntraced(function*(router) {
  const voice = yield* Voice
  const needs = yield* Needs
  const morning = yield* Mornings
  yield* router.add("GET", "/api/preview", Effect.gen(function*() {
    const query = yield* HttpRouter.schemaParams(Schema.Struct({ voice: Schema.String, speed: Schema.NumberFromString, need: Schema.optional(Schema.String) }))
    const need = [...(yield* needs.all), yield* morning.brief].find((n) => n !== undefined && n.id === query.need)
    const wav = yield* voice.say(need === undefined ? "Hi, this is how I sound." : aloud(need), pickVoice(query.voice), pickSpeed(query.speed))
    return HttpServerResponse.uint8Array(wav, { contentType: "audio/wav" })
  }))
}))

/** For T3 Code's agents. */
/** The tools for bots. BotDoor.ts says which thread asks. */
const ForBots = HttpRouter.use(Effect.fnUntraced(function*(router) {
  const tools = yield* BotTools
  yield* router.add("POST", "/bots", Effect.gen(function*() {
    const request = yield* HttpServerRequest.HttpServerRequest
    const answer = yield* tools.answer(request.headers["x-thread"] ?? "", yield* request.text)
    return answer === undefined ? HttpServerResponse.empty({ status: 202 }) : HttpServerResponse.text(answer, { contentType: "application/json" })
  }))
}))

const PlugIn = HttpRouter.use(Effect.fnUntraced(function*(router) {
  const plug = yield* Plug
  yield* router.add("POST", "/mcp", Effect.gen(function*() {
    const answer = yield* plug.answer(yield* (yield* HttpServerRequest.HttpServerRequest).text)
    return answer === undefined ? HttpServerResponse.empty({ status: 202 }) : HttpServerResponse.text(answer, { contentType: "application/json" })
  }))
}))

/**
 * Changes also need a custom header, which makes a browser ask permission first. Relay never gives it to other sites.
 * Agents cannot send that header, so `/mcp` turns away everything that comes from a web page instead.
 */
const Guard = HttpRouter.middleware(Effect.gen(function*() {
  const door = yield* Door
  return (next) =>
    Effect.gen(function*() {
      const { headers, method, source, url } = yield* HttpServerRequest.HttpServerRequest
      const peer = yield* Effect.promise(() => peerOf((source as IncomingMessage).socket))
      const welcome = door.allows({ host: headers.host ?? "", origin: headers.origin, person: headers["tailscale-user-login"], peer })
      const deliberate = method === "GET" || (url === "/mcp" ? headers.origin === undefined && headers["sec-fetch-site"] === undefined : headers["x-relay"] === "1")
      if (!welcome || !deliberate) return HttpServerResponse.empty({ status: 403 })
      // No other page may show Relay inside itself and trick the user into a click.
      return HttpServerResponse.setHeader(yield* next, "content-security-policy", "frame-ancestors 'none'")
    })
}), { global: true })

const Routes = Layer.mergeAll(
  HttpApiBuilder.layer(Api, { openapiPath: "/openapi.json" }).pipe(Layer.provide(Handlers)),
  Live,
  Preview,
  Back,
  PlugIn,
  ForBots,
  HttpStaticServer.layer({ root: join(config.root, "web"), cacheControl: "no-cache" })
).pipe(Layer.provide(Guard))

export const layer = HttpRouter.serve(Routes, { disableLogger: true }).pipe(
  Layer.provide(NodeHttpServer.layer(() => createServer().on("connection", peerOf), { port: config.port, host: "127.0.0.1" }))
)
