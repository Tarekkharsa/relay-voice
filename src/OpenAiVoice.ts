/**
 * Live voice with the user's own OpenAI API key, through OpenAI's official GPT-Live API. OpenAI bills that key by the
 * minute. Relay uses only the key the user gave it here, never one it finds on the computer.
 */
import { Effect, FileSystem, Option, Queue, Ref, Schema } from "effect"
import { HttpClient, HttpClientRequest } from "effect/http"
import { CallError, type CallNews, type Speaker, type Way } from "./Call.ts"
import { config } from "./Config.ts"
import { Status } from "./Status.ts"
import { liveVoice } from "./Voices.ts"

const Created = Schema.fromJsonString(Schema.Struct({
  session: Schema.Struct({ id: Schema.String }),
  transport: Schema.Struct({ sdp: Schema.String })
}))
const Problem = Schema.fromJsonString(Schema.Struct({ error: Schema.Struct({ message: Schema.String }) }))

const refused = new CallError({ message: "OpenAI does not accept this key. Add another one in the settings." })
const silent = new CallError({ message: "OpenAI did not answer. Try again." })
const missing = new CallError({ message: "Add your OpenAI key in the settings first." })

const message = (role: "developer" | "user" | "assistant", text: string) => ({
  type: "message",
  role,
  content: [{ type: role === "assistant" ? "output_text" : "input_text", text }]
})
const endings: Record<string, string> = {
  expired: "The call reached OpenAI's time limit. Call again.",
  content: "OpenAI's safety filter ended the call."
}

/** The events of one call. The end of the scope ends the call at OpenAI too, so it stops costing money. */
const attach = (id: string, key: string) =>
  Effect.gen(function*() {
    const events = yield* Queue.unbounded<any>()
    const socket = yield* Effect.acquireRelease(
      Effect.callback<WebSocket, CallError>((resume) => {
        const socket = new WebSocket(`${config.openAiUrl.replace(/^http/, "ws")}/live/sessions/${encodeURIComponent(id)}/attach`, { headers: { authorization: `Bearer ${key}` } } as any)
        socket.onmessage = ({ data }) => { Queue.offerUnsafe(events, JSON.parse(String(data))) }
        socket.onopen = () => resume(Effect.succeed(socket))
        socket.onerror = () => resume(Effect.fail(silent))
        socket.onclose = () => { Queue.offerUnsafe(events, { type: "gone" }) }
        return Effect.sync(() => socket.close())
      }),
      (socket) =>
        Effect.callback<void>((resume) => {
          if (socket.readyState !== WebSocket.OPEN) return resume(Effect.void)
          socket.addEventListener("close", () => resume(Effect.void))
          socket.addEventListener("message", ({ data }) => { if (JSON.parse(String(data)).type === "session.closed") resume(Effect.void) })
          socket.send(JSON.stringify({ type: "session.close", event_id: crypto.randomUUID() }))
        }).pipe(Effect.timeout("2 seconds"), Effect.ignore, Effect.andThen(Effect.sync(() => socket.close()))),
      { interruptible: true }
    )
    return { events, socket }
  })

/** GPT-Live sends pieces of words and never says that a sentence is finished. These pauses decide it. */
const pause = 700
const settle = 1200

export const make = Effect.gen(function*() {
  const http = yield* HttpClient.HttpClient
  const files = yield* FileSystem.FileSystem

  // In its own private file, so it never travels with bots and messages, and never leaves through the API.
  const key = yield* Ref.make(yield* files.readFileString(config.openAiKeyFile).pipe(Effect.map((text) => text.trim()), Effect.option))
  const send = (request: HttpClientRequest.HttpClientRequest, secret: string) =>
    http.execute(HttpClientRequest.bearerToken(request, secret)).pipe(
      Effect.flatMap((response) => Effect.map(response.text, (text) => ({ status: response.status, text }))),
      Effect.timeout("20 seconds"),
      Effect.mapError(() => silent)
    )

  const save = Effect.fnUntraced(function*(typed: string) {
    const wanted = typed.trim()
    if (!/^sk-[\w-]{16,}$/.test(wanted)) return yield* new CallError({ message: "That is not an OpenAI API key. It starts with “sk-”." })
    if (wanted.startsWith("sk-admin-")) return yield* new CallError({ message: "That key can manage your whole organization. Make a normal project key for Relay." })
    // Looking up a model is free. A key made only for voice may not do that, so just a clear "no" counts.
    const { status } = yield* send(HttpClientRequest.get(`${config.openAiUrl}/models/${config.openAiModel}`), wanted)
    if (status === 401) return yield* refused
    if (status >= 500) return yield* silent
    yield* files.writeFileString(config.openAiKeyFile, wanted, { mode: 0o600 }).pipe(Effect.mapError(() => new CallError({ message: "Relay could not save the key." })))
    yield* Ref.set(key, Option.some(wanted))
  })

  const open: Way["open"] = Effect.fn("OpenAiVoice.open")(function*({ greeting, history, offer, prompt, voice }) {
    const secret = yield* Ref.get(key)
    if (Option.isNone(secret)) return yield* missing
    const { status, text } = yield* send(HttpClientRequest.post(`${config.openAiUrl}/live/sessions`).pipe(HttpClientRequest.bodyJsonUnsafe({
      session: {
        model: config.openAiModel,
        instructions: `${prompt}\n\nTo hand over means to delegate. Do it at once, and the app gives you the result.`,
        input: [
          ...history.slice(-20).map((m) => message(m.from === "you" ? "user" : "assistant", m.text.slice(0, 400))),
          message("developer", `The user is on the line now. ${greeting} Use the language you spoke together before, or English. Then pause and listen.`)
        ],
        audio: { output: { voice: liveVoice(voice) } },
        delegation: { type: "client" },
        store: false
      },
      transport: { type: "webrtc", sdp: offer }
    })), secret.value)
    if (status === 401) return yield* refused
    if (status >= 400) {
      const why = Schema.decodeOption(Problem)(text)
      return yield* new CallError({ message: `OpenAI: ${Option.isSome(why) ? why.value.error.message.slice(0, 300) : `error ${status}`}` })
    }
    const { session, transport } = yield* Schema.decodeEffect(Created)(text).pipe(Effect.mapError(() => new CallError({ message: "OpenAI answered in a format Relay does not know." })))
    const { events, socket } = yield* attach(session.id, secret.value).pipe(
      Effect.timeout("8 seconds"),
      Effect.retry({ times: 2 }),
      Effect.mapError(() => silent)
    )

    const news = yield* Queue.unbounded<CallNews>()
    const said = { you: { text: "", end: 0 }, bot: { text: "", end: 0 } }
    /** What the user said since the last handover. A handover itself carries no words. */
    let request: Array<string> = []
    let latest = ""
    const finish = (from: Speaker) => {
      const text = said[from].text.trim()
      said[from].text = ""
      if (text === "") return
      if (from === "you") request.push(latest = text)
      Queue.offerUnsafe(news, { type: "line", from, text })
    }
    const hear = (from: Speaker, { delta, end_ms, start_ms }: { delta: string; start_ms: number; end_ms: number }) => {
      const other = from === "you" ? "bot" : "you"
      if (said[other].end + pause <= start_ms) finish(other)
      if (said[from].end + settle * 2 <= start_ms) finish(from)
      said[from].text += delta
      said[from].end = end_ms
      Queue.offerUnsafe(news, { type: "words", from, text: delta })
    }
    yield* Effect.gen(function*() {
      while (true) {
        const talking = said.you.text !== "" || said.bot.text !== ""
        const event = yield* talking
          ? Queue.take(events).pipe(Effect.timeoutOrElse({ duration: settle, orElse: () => Effect.succeed({ type: "quiet" }) }))
          : Queue.take(events)
        if (event.type === "session.input_transcript.delta") hear("you", event)
        if (event.type === "session.output_transcript.delta") hear("bot", event)
        if (event.type === "quiet") {
          finish("you")
          finish("bot")
        }
        // The last words can arrive just after the handover.
        if (event.type === "session.delegation.created" && event.delegation?.target === "client") {
          yield* Queue.offer(events, { type: "handover", id: event.delegation.id }).pipe(Effect.delay("500 millis"), Effect.forkScoped)
        }
        if (event.type === "handover") {
          finish("you")
          Queue.offerUnsafe(news, { type: "asked", id: event.id, text: request.slice(-3).join(" ") || latest || "What they just asked for in this call." })
          request = []
        }
        if (event.type === "error") yield* Effect.logWarning(`OpenAI voice: ${String(event.error?.message).slice(0, 300)}`)
        if (event.type === "session.closed" || event.type === "gone") {
          finish("you")
          finish("bot")
          Queue.offerUnsafe(news, { type: "ended", text: event.type === "gone" ? "The call was cut off." : endings[event.reason] ?? "OpenAI ended the call." })
          return
        }
      }
    }).pipe(Effect.forkScoped)

    const append = (type: string) => (content: string, id?: string) =>
      Effect.sync(() => {
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type, event_id: crypto.randomUUID(), delegation_id: id ?? null, content: content.slice(0, 1200) }))
      })
    return { answer: transport.sdp, next: Queue.take(news), say: append("session.commentary.append"), note: append("session.thinking.append") }
  })

  const check = Effect.map(Ref.get(key), (now) => Status.make(Option.isSome(now)
    ? { state: "ready", text: `your key ending in ${now.value.slice(-4)}` }
    : { state: "failed", text: "Add your OpenAI key again" }))
  return {
    check,
    turnOn: Effect.fnUntraced(function*(done: (status: Status) => Effect.Effect<void, CallError>, typed?: string) {
      if (typed !== undefined) yield* save(typed)
      else if (Option.isNone(yield* Ref.get(key))) return yield* missing
      yield* done(yield* check)
      return {}
    }),
    turnOff: Effect.void,
    open,
    /** The end of the saved key, so the user can recognise it. */
    saved: Effect.map(Ref.get(key), (now) => Option.isSome(now) ? now.value.slice(-4) : undefined),
    forget: files.remove(config.openAiKeyFile, { force: true }).pipe(
      Effect.mapError(() => new CallError({ message: "Relay could not remove the key." })),
      Effect.andThen(Ref.set(key, Option.none()))
    )
  }
})
