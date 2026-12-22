/** The morning brief: at the hour the user chose, Atlas looks at everything once and says what needs them. */
import { Clock, Context, Effect, Layer } from "effect"
import type { Message, Morning, Need } from "./Domain.ts"
import { Journal } from "./Journal.ts"
import { Relay, RelayError } from "./Relay.ts"
import { Store, type StoreError } from "./Store.ts"

export class Mornings extends Context.Service<Mornings, {
  readonly settings: Effect.Effect<Morning>
  readonly change: (change: { readonly on?: boolean; readonly at?: string; readonly weekends?: boolean }) => Effect.Effect<void, StoreError>
  /** Make one now, without waiting for it. */
  readonly now: Effect.Effect<void, RelayError>
  /** Today's brief, as a card. */
  readonly brief: Effect.Effect<Need | undefined>
}>()("relay/Mornings") {}

/** Off until the user turns it on, because it uses their Claude or ChatGPT plan. */
const first: Morning = { on: false, at: "09:00", weekends: false }
const two = (n: number) => String(n).padStart(2, "0")
const dayOf = (now: Date) => `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`
const minutes = (at: string) => Number(at.slice(0, 2)) * 60 + Number(at.slice(3))

/** A computer that slept at that hour makes it when it wakes up, but not in the afternoon. Pure. */
export const isDue = ({ at, last, on, weekends }: Morning, now: Date): boolean => {
  const late = now.getHours() * 60 + now.getMinutes() - minutes(at)
  return on && last !== dayOf(now) && late >= 0 && late < 240 && (weekends || (now.getDay() !== 0 && now.getDay() !== 6))
}
/** It stays a card for half a day. Pure. */
export const cardOf = (messages: ReadonlyArray<Message>, now: number): Need | undefined => {
  const brief = messages.findLast((m) => m.kind === "brief")
  if (brief === undefined || now - Date.parse(brief.at) > 12 * 3_600_000) return undefined
  const text = brief.text.split(/\n\s*\n/)[0]!.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`#]+/g, "").trim()
  return { id: `brief:${brief.at}`, kind: "brief", title: "Morning brief", text, questions: [], threadId: "", locked: false, at: brief.at }
}

export const layer = Layer.effect(Mornings, Effect.gen(function*() {
  const relay = yield* Relay
  const journal = yield* Journal
  const store = yield* Store
  const life = yield* Effect.scope
  const settings = Effect.map(store.get, (saved) => saved.morning ?? first)
  const today = Effect.map(Clock.currentTimeMillis, (now) => new Date(now))
  const save = (change: Partial<Morning>) => store.modify((saved) => [undefined, { ...saved, morning: { ...(saved.morning ?? first), ...change } }])

  yield* Effect.gen(function*() {
    const now = yield* today
    if (!isDue(yield* settings, now)) return
    if (yield* relay.brief) return yield* save({ last: dayOf(now) })
    yield* Effect.sleep("3 minutes") // Atlas is busy with something else.
  }).pipe(
    // T3 Code is closed, or nobody is signed in there. Asking every moment would not help.
    Effect.catch((error) => Effect.andThen(journal.note("problem", `No morning brief yet: ${error.message}`), Effect.sleep("10 minutes"))),
    Effect.andThen(Effect.sleep("20 seconds")),
    Effect.forever,
    Effect.forkScoped
  )

  return Mornings.of({
    settings,
    change: Effect.fn("Mornings.change")(function*(change) {
      const now = yield* today, next = { ...(yield* settings), ...change }
      // Choosing nine o'clock at ten means tomorrow.
      yield* save({ ...change, ...(isDue(next, now) ? { last: dayOf(now) } : {}) })
    }),
    now: Effect.gen(function*() {
      if ((yield* relay.busy)["atlas"] !== undefined) return yield* new RelayError({ message: "Atlas is busy. Try again in a moment." })
      yield* relay.brief.pipe(
        Effect.catch((error) => journal.note("problem", `No morning brief: ${error.message}`)),
        Effect.forkIn(life)
      )
    }),
    brief: Effect.gen(function*() {
      return cardOf((yield* store.get).messages, yield* Clock.currentTimeMillis)
    })
  })
}))
