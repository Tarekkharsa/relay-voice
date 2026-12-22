/**
 * What happened, how long it took and what failed, so the user can review it. It is one file on this computer, and it
 * never holds what somebody said. `about` can hold a thread's title, so a report that leaves this computer goes without.
 */
import { Clock, Context, DateTime, Effect, FileSystem, Layer, Ref, Schema } from "effect"
import { config } from "./Config.ts"
import { Entry } from "./Domain.ts"

export class Journal extends Context.Service<Journal, {
  /** Newest last. */
  readonly all: Effect.Effect<ReadonlyArray<Entry>>
  readonly note: (kind: Entry["kind"], text: string, more?: { readonly about?: string; readonly seconds?: number; readonly change?: string }) => Effect.Effect<void>
  /** Does the work, and notes how long it took. */
  readonly timed: <A, E, R>(text: string, work: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
}>()("relay/Journal") {}

const most = 500
const Line = Schema.fromJsonString(Entry)

export const layer = Layer.effect(Journal, Effect.gen(function*() {
  const files = yield* FileSystem.FileSystem
  const file = config.journalFile
  const before = yield* files.readFileString(file).pipe(Effect.orElseSucceed(() => ""))
  const known = yield* Effect.forEach(before.split("\n").filter((line) => line !== "").slice(-most), (line) => Effect.option(Schema.decodeEffect(Line)(line)))
  const entries = yield* Ref.make<ReadonlyArray<Entry>>(known.flatMap((entry) => entry._tag === "Some" ? [entry.value] : []))
  const write = (lines: ReadonlyArray<Entry>, flag: "a" | "w") =>
    Effect.forEach(lines, (entry) => Schema.encodeEffect(Line)(entry)).pipe(
      Effect.flatMap((texts) => files.writeFileString(file, texts.map((text) => `${text}\n`).join(""), { flag, mode: 0o600 })),
      Effect.ignore // A full disk must not stop a call.
    )
  yield* write(yield* Ref.get(entries), "w") // Only the newest ones stay.

  const note: Journal["Service"]["note"] = Effect.fnUntraced(function*(kind, text, more = {}) {
    const entry: Entry = {
      at: DateTime.formatIso(yield* DateTime.now), kind, text: text.slice(0, 300),
      ...(more.about === undefined ? {} : { about: more.about.slice(0, 120) }),
      ...(more.change === undefined ? {} : { change: more.change }),
      ...(more.seconds === undefined ? {} : { seconds: Math.round(more.seconds * 10) / 10 })
    }
    yield* Ref.update(entries, (all) => [...all, entry].slice(-most))
    yield* write([entry], "a")
  })
  return Journal.of({
    all: Ref.get(entries),
    note,
    timed: (text, work) =>
      Effect.flatMap(Clock.currentTimeMillis, (start) =>
        work.pipe(Effect.tap(() => Effect.flatMap(Clock.currentTimeMillis, (end) => note("work", text, { seconds: (end - start) / 1000 })))))
  })
}))
