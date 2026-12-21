/**
 * Live voice with a ChatGPT subscription, through the user's own Codex and its experimental `thread/realtime` methods.
 * OpenAI may change them, so nothing outside this file depends on them.
 */
import { Effect, Exit, Option, Ref, Scope } from "effect"
import { ChildProcessSpawner } from "effect/process"
import { type Call, CallError, type CallNews, type Way } from "./Call.ts"
import * as Codex from "./Codex.ts"
import { Status } from "./Status.ts"

const show = (account: Codex.Account | undefined) =>
  Status.make(account?.type === "chatgpt"
    ? { state: "ready", text: account.text }
    : { state: "failed", text: "Codex is no longer signed in with a ChatGPT plan" })
const failed = (error: { readonly message: string }) => new CallError({ message: error.message })

const letters = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "")
/** How long to wait for the end of a sentence that is handed over early, and for words that may still come. */
const sentence = 2000
const anything = 700

/**
 * The voice hands work over while the user still speaks, with a piece of the sentence such as "that one", and it often
 * hands over the same words again. This keeps what the user really said since the last time.
 */
const requests = () => {
  let lines: Array<{ text: string; at: number }> = []
  /** The words of the sentence that is not finished yet, and how many of its letters were handed over already. */
  let partial = "", used = 0
  let last = ""
  const words = () => {
    const newest = lines.at(-1)?.at ?? 0
    return [...lines.filter(({ at }) => at > newest - 20_000).map(({ text }) => text), partial.trim()].filter((t) => t !== "").join(" ")
  }
  return {
    heard: (text: string) => { partial += text },
    finished: (text: string) => {
      let skip = used, at = 0
      while (skip > 0 && at < text.length) if (letters(text[at++]!) !== "") skip--
      partial = ""
      used = 0
      const rest = text.slice(at).trim()
      if (letters(rest) !== "") lines.push({ text: rest, at: Date.now() })
    },
    /** How long to wait before `take` knows everything. */
    patience: (piece: string) => {
      const known = letters(words())
      if (partial === "" && known !== "" && known.includes(letters(piece))) return 0
      return partial === "" && letters(last).includes(letters(piece)) ? anything : sentence
    },
    take: (pieces: ReadonlyArray<string>) => {
      const known = words(), before = letters(`${last} ${known}`)
      const text = [known, ...pieces.filter((piece) => !before.includes(letters(piece)))].join(" ").trim()
      used += letters(partial).length
      partial = ""
      lines = []
      if (text !== "") last = text
      return text
    }
  }
}

export const make = Effect.gen(function*() {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const life = yield* Effect.scope
  const here = Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner)

  /** The sign-in somebody started last. A new one ends it. */
  const waiting = yield* Ref.make<Scope.Closeable | undefined>(undefined)
  const stopWaiting = Effect.flatMap(Ref.getAndSet(waiting, undefined), (old) => old === undefined ? Effect.void : Scope.close(old, Exit.void))

  const turnOn: Way["turnOn"] = (done, { account: agreed }) =>
    Effect.gen(function*() {
      yield* stopWaiting
      const scope = yield* Scope.fork(life)
      yield* Ref.set(waiting, scope)
      return yield* Effect.gen(function*() {
        const codex = yield* Codex.connect
        const account = yield* codex.account
        if (account?.type === "chatgpt") {
          yield* Effect.forkIn(Scope.close(scope, Exit.void), life)
          // It may be the account from work, so the user sees it before it pays for anything.
          if (agreed !== account.text) return { account: account.text }
          yield* done(show(account))
          return {}
        }
        // Signing in here would replace what the user chose for Codex.
        if (account !== undefined) {
          return yield* new CallError({ message: "Your Codex uses a paid API key, not a ChatGPT plan. Run `codex login`, choose ChatGPT, then try again." })
        }
        const { userCode, verificationUrl } = yield* codex.request("account/login/start", { type: "chatgptDeviceCode" })
        yield* Effect.gen(function*() {
          while (true) {
            const { method, params } = Codex.parse(yield* codex.next) ?? {}
            if (method === "account/login/completed") return params.success === true ? yield* done(show(yield* codex.account)) : undefined
          }
        }).pipe(Effect.timeout("15 minutes"), Effect.ignore, Effect.ensuring(Effect.forkIn(Scope.close(scope, Exit.void), life)), Effect.forkIn(scope))
        return { url: verificationUrl as string, code: userCode as string }
      }).pipe(Scope.provide(scope), Effect.tapError(() => stopWaiting))
    }).pipe(Effect.mapError(failed), here)

  const open: Way["open"] = Effect.fn("ChatGptVoice.open")(function*({ greeting, history, offer, prompt }) {
    // Codex also gives each handover to its own model. Relay answers those itself, so that model stays quiet.
    const codex = yield* Codex.open("Reply with only: OK").pipe(Effect.mapError(failed))
    const { threadId } = codex
    yield* codex.request("thread/realtime/start", {
      threadId,
      version: "v3",
      outputModality: "audio",
      transport: { type: "webrtc", sdp: offer },
      prompt,
      initialItems: history.map((m) => ({ role: m.from === "you" ? "user" : "assistant", text: m.text })),
      includeStartupContext: false,
      clientManagedHandoffs: true
    }).pipe(Effect.mapError(failed))

    const note = (text: string) => codex.send("thread/realtime/appendText", { threadId, role: "developer", text: `[Relay] ${text}` })
    const say = (text: string, _id?: string, more = "") =>
      note(`${text} Tell the user now, in your own words and in one or two short sentences.${more === "" ? "" : `\n\nOnly if they ask for more, use this and do not hand over: ${more}`}`)
    const event = Effect.map(codex.next, Codex.parse)

    const answer = yield* Effect.gen(function*() {
      while (true) {
        const { method, params } = (yield* event) ?? {}
        if (method === "thread/realtime/sdp") return params.sdp as string
        if (method === "thread/realtime/error") return yield* new CallError({ message: `ChatGPT voice: ${String(params.message).slice(0, 300)}` })
      }
    }).pipe(
      Effect.timeout("15 seconds"),
      Effect.mapError((error) => error instanceof CallError ? error : new CallError({ message: "ChatGPT voice did not pick up. Try again." }))
    )
    yield* note(`The user is on the line now. ${greeting}`).pipe(Effect.delay("1200 millis"), Effect.forkScoped)

    const said = requests()
    let asked: { pieces: ReadonlyArray<string>; at: number } | undefined
    const next = Effect.gen(function*(): Effect.fn.Return<CallNews, "closed"> {
      while (true) {
        const left = asked === undefined ? Infinity : asked.at + Math.max(...asked.pieces.map(said.patience)) - Date.now()
        if (asked !== undefined && left <= 0) {
          const { pieces } = asked
          asked = undefined
          return { type: "asked", text: said.take(pieces) }
        }
        const message = asked === undefined ? yield* event : yield* Effect.timeoutOption(event, left).pipe(Effect.map(Option.getOrUndefined))
        const { method, params } = message ?? {}
        const from = params?.role === "user" ? "you" : "bot"
        if (method === "thread/realtime/transcript/delta") {
          if (from === "you") said.heard(params.delta)
          return { type: "words", from, text: params.delta }
        }
        if (method === "thread/realtime/transcript/done") {
          const text = params.text.trim().replace(/([.!?])(?=[A-Z])/g, "$1 ")
          if (from === "you") said.finished(text)
          return { type: "line", from, text }
        }
        if (method === "thread/realtime/itemAdded" && params.item?.type === "handoff_request") {
          const piece = String(params.item.input_transcript ?? "")
          // Two at once are one request.
          asked = asked === undefined ? { pieces: [piece], at: Date.now() } : { ...asked, pieces: [...asked.pieces, piece] }
        }
        if (method === "thread/realtime/error") return { type: "ended", text: `ChatGPT voice: ${String(params.message).slice(0, 300)}` }
        if (method === "thread/realtime/closed") return { type: "ended", text: "ChatGPT ended the call." }
        if (message !== undefined && Codex.wantsTool(message)) return { type: "ended", text: "ChatGPT tried to use a tool, so Relay ended the call." }
      }
    }).pipe(Effect.catch(() => Effect.succeed<CallNews>({ type: "ended", text: "The call was cut off." })))

    return { answer, next, say, note } satisfies Call
  }, here)

  return {
    check: Effect.flatMap(Codex.connect, (codex) => codex.account).pipe(
      Effect.orElseSucceed(() => undefined),
      Effect.scoped,
      here,
      Effect.map(show)
    ),
    turnOn,
    turnOff: stopWaiting,
    open
  } satisfies Way
})
