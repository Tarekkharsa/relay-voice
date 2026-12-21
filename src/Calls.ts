/**
 * Live phone calls: the user and the bot can talk at the same time. The sound travels directly between the browser and
 * the voice service over WebRTC. Relay sees only the words, and decides everything else. It is off until the user picks
 * a way to pay for it.
 */
import { Context, Effect, Layer, Ref, type Scope } from "effect"
import { type Call, CallError, type CallRequest, type Choice, type SignIn, type Way } from "./Call.ts"
import * as ChatGptVoice from "./ChatGptVoice.ts"
import type { LiveWay } from "./Domain.ts"
import * as OpenAiVoice from "./OpenAiVoice.ts"
import { Status } from "./Status.ts"
import { Store } from "./Store.ts"

export type { Call, CallNews, CallRequest } from "./Call.ts"

export class Calls extends Context.Service<Calls, {
  /** Ready means that the user turned it on, and says which account pays. */
  readonly status: Effect.Effect<Status & { readonly way?: LiveWay }>
  /** The end of the saved OpenAI key, if there is one. */
  readonly key: Effect.Effect<string | undefined>
  readonly turnOn: (way: LiveWay, choice?: Choice) => Effect.Effect<SignIn, CallError>
  /** The user stays signed in to Codex, and the OpenAI key stays saved. */
  readonly turnOff: Effect.Effect<void, CallError>
  readonly forgetKey: Effect.Effect<void, CallError>
  /** Closing the scope hangs up. */
  readonly open: (call: CallRequest) => Effect.Effect<Call, CallError, Scope.Scope>
}>()("relay/Calls") {}

const make = Effect.gen(function*() {
  const store = yield* Store
  const openai = yield* OpenAiVoice.make
  const ways: Record<LiveWay, Way> = { chatgpt: yield* ChatGptVoice.make, openai }

  const off = Status.make({ state: "off", text: "Live voice is off" })
  const status = yield* Ref.make(off)
  const chosen = Effect.map(store.get, (saved) => saved.live)
  const choose = (way: LiveWay | undefined, now: Status) =>
    store.modify(({ live: _, ...saved }) => [undefined, way === undefined ? saved : { ...saved, live: way }]).pipe(
      Effect.mapError(({ message }) => new CallError({ message })),
      Effect.andThen(Ref.set(status, now))
    )
  // No account is even looked at while live voice is off.
  const before = yield* chosen
  if (before !== undefined) yield* Effect.forkScoped(Effect.flatMap(ways[before].check, (now) => Ref.set(status, now)))

  const turnOff = ways.chatgpt.turnOff.pipe(Effect.andThen(choose(undefined, off)))
  return Calls.of({
    status: Effect.gen(function*() {
      const way = yield* chosen
      return way === undefined ? off : { ...(yield* Ref.get(status)), way }
    }),
    key: openai.saved,
    turnOn: Effect.fn("Calls.turnOn")(function*(way, choice = {}) {
      yield* ways.chatgpt.turnOff
      return yield* ways[way].turnOn((now) => choose(way, now), choice)
    }),
    turnOff,
    forgetKey: Effect.gen(function*() {
      yield* openai.forget
      if ((yield* chosen) === "openai") yield* turnOff
    }),
    open: Effect.fn("Calls.open")(function*(call) {
      const way = yield* chosen
      if (way === undefined) return yield* new CallError({ message: "Turn on live voice in the settings first." })
      return yield* ways[way].open(call)
    })
  })
})

export const layer = Layer.effect(Calls, make)
