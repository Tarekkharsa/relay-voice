/** Relay's memory: one JSON file, checked against the schema when it is read and written whole. */
import { Context, Effect, FileSystem, Layer, Path, Schema, SynchronizedRef } from "effect"
import { config } from "./Config.ts"
import { Saved } from "./Domain.ts"
import { firstContacts, upToDate } from "./People.ts"

export class StoreError extends Schema.TaggedError<StoreError>()("StoreError", { message: Schema.String }) {}

export class Store extends Context.Service<Store, {
  readonly get: Effect.Effect<Saved>
  /** Runs one change at a time and saves it before returning, so two clicks cannot both win. */
  readonly modify: <A>(change: (saved: Saved) => readonly [A, Saved]) => Effect.Effect<A, StoreError>
}>()("relay/Store") {}

const SavedJson = Schema.fromJsonString(Saved)

const make = Effect.gen(function*() {
  const files = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const file = config.savedFile
  yield* files.makeDirectory(path.dirname(file), { recursive: true })
  yield* files.makeDirectory(config.emptyDir, { recursive: true })

  const write = Effect.fnUntraced(function*(saved: Saved) {
    const text = yield* Schema.encodeEffect(SavedJson)(saved)
    // Write beside the file and rename, so a crash cannot leave half a file.
    yield* files.writeFileString(`${file}.new`, text, { mode: 0o600 })
    yield* files.rename(`${file}.new`, file)
  }, Effect.mapError((cause) => new StoreError({ message: `Relay could not save: ${cause.message}` })))

  const start = upToDate((yield* files.exists(file))
    ? yield* files.readFileString(file).pipe(Effect.flatMap(Schema.decodeEffect(SavedJson)))
    : { contacts: firstContacts, messages: [] })

  const ref = yield* SynchronizedRef.make<Saved>(start)

  return Store.of({
    get: SynchronizedRef.get(ref),
    modify: (change) =>
      SynchronizedRef.modifyEffect(ref, (saved) => {
        const [result, next] = change(saved)
        return next === saved ? Effect.succeed([result, saved]) : write(next).pipe(Effect.as([result, next]))
      })
  })
})

export const layer = Layer.effect(Store, make)
