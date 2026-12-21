/**
 * Live voice with a ChatGPT subscription, through the user's own Codex and its experimental `thread/realtime` methods.
 * OpenAI may change them, so nothing outside this file depends on them.
 */
import { Effect, Exit, Ref, Scope } from "effect"
import { ChildProcessSpawner } from "effect/process"
import { type Call, CallError, type CallNews, type Way } from "./Call.ts"
import * as Codex from "./Codex.ts"
import { Status } from "./Status.ts"

const show = (account: Codex.Account | undefined) =>
  Status.make(account?.type === "chatgpt"
    ? { state: "ready", text: account.text }
    : { state: "failed", text: "Codex is no longer signed in with a ChatGPT plan" })
const failed = (error: { readonly message: string }) => new CallError({ message: error.message })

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
    const say = (text: string) => note(`${text} Tell the user now, in your own words and in one or two short sentences.`)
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

    const next = Effect.gen(function*(): Effect.fn.Return<CallNews, "closed"> {
      while (true) {
        const message = yield* event
        const { method, params } = message ?? {}
        const from = params?.role === "user" ? "you" : "bot"
        if (method === "thread/realtime/transcript/delta") return { type: "words", from, text: params.delta }
        if (method === "thread/realtime/transcript/done") return { type: "line", from, text: params.text.trim().replace(/([.!?])(?=[A-Z])/g, "$1 ") }
        if (method === "thread/realtime/itemAdded" && params.item?.type === "handoff_request") {
          return { type: "asked", text: String(params.item.input_transcript) }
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
