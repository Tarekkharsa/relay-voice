/**
 * Live phone calls: the user and the bot can talk at the same time. The sound travels directly between the
 * browser and the voice service over WebRTC. Relay sees only the words, and decides everything else.
 *
 * This adapter uses the voice that comes with a ChatGPT subscription, through Codex's experimental
 * `thread/realtime` methods. OpenAI may change them, so nothing outside this file depends on them. It is off until the
 * user turns it on.
 */
import { Context, Effect, Exit, Layer, Ref, Schema, Scope } from "effect"
import { ChildProcessSpawner } from "effect/process"
import * as Codex from "./Codex.ts"
import { Status } from "./Status.ts"
import { Store } from "./Store.ts"

export class CallError extends Schema.TaggedError<CallError>()("CallError", { message: Schema.String }) {}

export type Speaker = "you" | "bot"
export type CallNews =
  /** Words as they are spoken. */
  | { readonly type: "words"; readonly from: Speaker; readonly text: string }
  /** The complete words, once that speaker has finished. */
  | { readonly type: "line"; readonly from: Speaker; readonly text: string }
  /** The voice hands over something it cannot do itself. */
  | { readonly type: "asked"; readonly text: string }
  | { readonly type: "ended"; readonly text: string }

export interface Call {
  /** The WebRTC answer for the browser. */
  readonly answer: string
  readonly next: Effect.Effect<CallNews>
  /** Something the voice should know, or say in its own words. It waits for a natural pause. */
  readonly tell: (text: string) => Effect.Effect<void>
}

export class Calls extends Context.Service<Calls, {
  /** Ready means that the user turned it on, and says which account pays. */
  readonly status: Effect.Effect<Status>
  /** Gives a page of OpenAI and the code to type there, when Codex has no sign-in yet. */
  readonly turnOn: Effect.Effect<{ readonly url?: string; readonly code?: string }, CallError>
  /** The user stays signed in to Codex. */
  readonly turnOff: Effect.Effect<void, CallError>
  /** Closing the scope hangs up. */
  readonly open: (call: {
    /** The WebRTC offer from the browser. */
    readonly offer: string
    readonly prompt: string
    readonly history: ReadonlyArray<{ readonly from: Speaker; readonly text: string }>
  }) => Effect.Effect<Call, CallError, Scope.Scope>
}>()("relay/Calls") {}

const failed = (error: { readonly message: string }) => new CallError({ message: error.message })

const make = Effect.gen(function*() {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

  const store = yield* Store
  const life = yield* Effect.scope
  const here = Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner)

  const off = Status.make({ state: "off", text: "Live voice is off" })
  const status = yield* Ref.make(off)
  const show = (account: Codex.Account | undefined) =>
    Ref.set(status, Status.make(account?.type === "chatgpt"
      ? { state: "ready", text: account.text }
      : { state: "failed", text: "Codex is no longer signed in with a ChatGPT plan" }))
  const turned = (live: boolean) => store.modify((saved) => [undefined, { ...saved, live }])
  // Codex is not even asked while live voice is off.
  if ((yield* store.get).live === true) {
    yield* Effect.flatMap(Codex.connect, (codex) => codex.account).pipe(Effect.orElseSucceed(() => undefined), Effect.flatMap(show), Effect.scoped, here, Effect.forkScoped)
  }

  /** The sign-in somebody started last. A new one ends it. */
  const waiting = yield* Ref.make<Scope.Closeable | undefined>(undefined)
  const stopWaiting = Effect.flatMap(Ref.getAndSet(waiting, undefined), (old) => old === undefined ? Effect.void : Scope.close(old, Exit.void))
  const turnOn = Effect.gen(function*() {
    yield* stopWaiting
    const scope = yield* Scope.fork(life)
    yield* Ref.set(waiting, scope)
    return yield* Effect.gen(function*() {
      const codex = yield* Codex.connect
      const account = yield* codex.account
      const done = Effect.andThen(turned(true), Effect.flatMap(codex.account, show))
      if (account?.type === "chatgpt") {
        yield* done
        yield* Effect.forkIn(stopWaiting, life)
        return {}
      }
      // Signing in here would replace what the user chose for Codex.
      if (account !== undefined) {
        return yield* new CallError({ message: "Your Codex uses a paid API key, and Relay never spends that. Run `codex login`, choose ChatGPT, then try again." })
      }
      const { userCode, verificationUrl } = yield* codex.request("account/login/start", { type: "chatgptDeviceCode" })
      yield* Effect.gen(function*() {
        while (true) {
          const { method, params } = Codex.parse(yield* codex.next) ?? {}
          if (method === "account/login/completed") return params.success === true ? yield* done : undefined
        }
      }).pipe(Effect.timeout("15 minutes"), Effect.ignore, Effect.ensuring(Effect.forkIn(Scope.close(scope, Exit.void), life)), Effect.forkIn(scope))
      return { url: verificationUrl as string, code: userCode as string }
    }).pipe(Scope.provide(scope), Effect.tapError(() => stopWaiting))
  }).pipe(Effect.mapError(failed), here)
  const turnOff = stopWaiting.pipe(
    Effect.andThen(turned(false)),
    Effect.andThen(Ref.set(status, off)),
    Effect.mapError(failed)
  )

  const open: Calls["Service"]["open"] = Effect.fn("Calls.open")(function*({ history, offer, prompt }) {
    if ((yield* store.get).live !== true) return yield* new CallError({ message: "Turn on live voice in the settings first." })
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

    const tell = (text: string) => codex.send("thread/realtime/appendText", { threadId, role: "developer", text })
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

    return { answer, next, tell }
  }, here)

  return Calls.of({ open, turnOn, turnOff, status: Ref.get(status) })
})

export const layer = Layer.effect(Calls, make)
