/** Text to speech with Kokoro, on this computer. */
import { AutoTokenizer, env, StyleTextToSpeech2Model } from "@huggingface/transformers"
import { Context, Deferred, Effect, FileSystem, Layer, Ref, Schedule, Schema, Semaphore } from "effect"
import { KokoroTTS } from "kokoro-js"
import { join } from "node:path"
import { config } from "./Config.ts"
import type { Status } from "./Status.ts"

export class VoiceError extends Schema.TaggedError<VoiceError>()("VoiceError", { message: Schema.String }) {}

export class Voice extends Context.Service<Voice, {
  readonly status: Effect.Effect<Status>
  /** Returns a WAV file. Waits for the model if it is still loading. */
  readonly say: (text: string, voice: string, speed: number) => Effect.Effect<Uint8Array, VoiceError>
}>()("relay/Voice") {}

const name = "onnx-community/Kokoro-82M-v1.0-ONNX"
/** One exact version, so a change at Hugging Face never reaches a user unseen. */
const revision = "1939ad2a8e416c0acfeecc08a694d14ef25f2231"

const make = Effect.gen(function*() {
  env.cacheDir = config.modelsDir
  const status = yield* Ref.make<Status>({ state: "starting", text: "Loading voice" })
  const setStatus = (next: Status) => Ref.set(status, next)
  const model = yield* Deferred.make<KokoroTTS, VoiceError>()
  // One sentence at a time: parallel runs compete for the same processor cores.
  const turn = yield* Semaphore.make(1)

  const files = yield* FileSystem.FileSystem
  const folder = join(config.modelsDir, name, revision)
  const complete = join(folder, "complete")

  const load = Effect.tryPromise({
    try: async () => {
      const progress_callback = (step: { status: string; file?: string; progress?: number }) => {
        if (step.status !== "progress" || !step.file?.endsWith(".onnx")) return
        const done = Math.floor(step.progress ?? 0)
        Effect.runSync(setStatus({ state: "starting", text: done < 100 ? `Voice ${done}%` : "Loading voice" }))
      }
      const [model, tokenizer] = await Promise.all([
        StyleTextToSpeech2Model.from_pretrained(name, { revision, dtype: "fp32", device: "cpu", progress_callback }),
        AutoTokenizer.from_pretrained(name, { revision })
      ])
      return new KokoroTTS(model as StyleTextToSpeech2Model, tokenizer)
    },
    catch: (cause) => cause
  }).pipe(Effect.tapError((cause) => Effect.logWarning("Kokoro did not load", cause)))
  // Only a load that worked leaves the mark. Without it the files may be half a download, so they are fetched again.
  // They are never tried first: after one broken file the speech library refuses every other one, until a restart.
  const fresh = Effect.flatMap(files.exists(complete), (whole) => whole ? Effect.void : files.remove(folder, { recursive: true, force: true }))
  yield* fresh.pipe(
    Effect.andThen(load),
    Effect.retry({ times: 2, schedule: Schedule.spaced("5 seconds") }),
    Effect.tap(() => Effect.ignore(files.writeFileString(complete, ""))),
    Effect.tapError(() => Effect.ignore(files.remove(complete, { force: true }))),
    Effect.mapError(() => new VoiceError({ message: "The voice did not load, so answers are text only. Check the internet, then run: relay start" })),
    Effect.tap(() => setStatus({ state: "ready", text: "Kokoro · on this computer" })),
    Effect.tapError((error) => setStatus({ state: "failed", text: error.message })),
    (load) => Deferred.complete(model, load),
    Effect.forkScoped
  )

  const say = Effect.fn("Voice.say")(function*(text: string, voice: string, speed: number) {
    const tts = yield* Deferred.await(model)
    return yield* turn.withPermits(1)(Effect.tryPromise({
      try: async () => new Uint8Array((await tts.generate(text, { voice: voice as "af_heart", speed })).toWav()),
      catch: () => new VoiceError({ message: "The voice could not read that sentence." })
    }))
  })

  return Voice.of({ status: Ref.get(status), say })
})

export const layer = Layer.effect(Voice, make)
