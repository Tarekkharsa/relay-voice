/** Text to speech with Kokoro, on this computer. */
import { env } from "@huggingface/transformers"
import { Context, Deferred, Effect, Layer, Ref, Schema, Semaphore } from "effect"
import { KokoroTTS } from "kokoro-js"
import { config } from "./Config.ts"
import type { Status } from "./Status.ts"

export class VoiceError extends Schema.TaggedError<VoiceError>()("VoiceError", { message: Schema.String }) {}

export class Voice extends Context.Service<Voice, {
  readonly status: Effect.Effect<Status>
  /** Returns a WAV file. Waits for the model if it is still loading. */
  readonly say: (text: string, voice: string, speed: number) => Effect.Effect<Uint8Array, VoiceError>
}>()("relay/Voice") {}

const make = Effect.gen(function*() {
  env.cacheDir = config.modelsDir
  const status = yield* Ref.make<Status>({ state: "starting", text: "Kokoro is loading" })
  const setStatus = (next: Status) => Ref.set(status, next)
  const model = yield* Deferred.make<KokoroTTS, VoiceError>()
  // One sentence at a time: parallel runs compete for the same processor cores.
  const turn = yield* Semaphore.make(1)

  yield* Effect.tryPromise({
    try: () => KokoroTTS.from_pretrained("onnx-community/Kokoro-82M-v1.0-ONNX", { dtype: "fp32", device: "cpu" }),
    catch: () => new VoiceError({ message: "The voice did not load. Replies stay as text." })
  }).pipe(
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
