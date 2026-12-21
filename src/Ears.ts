/**
 * Speech to text with Hex, on this computer. Uses the Hex app when it is running, otherwise starts
 * Hex's own local service. Both speak the same API, described in Hex's local-transcription-service.md.
 */
import { Context, Effect, FileSystem, Layer, Option, Ref, Schema, Stream } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { config } from "./Config.ts"
import * as LineProcess from "./LineProcess.ts"
import type { Status } from "./Status.ts"

export class EarsError extends Schema.TaggedError<EarsError>()("EarsError", { message: Schema.String }) {}

export class Ears extends Context.Service<Ears, {
  readonly status: Effect.Effect<Status>
  /** `wav` is a complete recording. Fails until the status is ready. */
  readonly hear: (wav: Uint8Array) => Effect.Effect<string, EarsError>
}>()("relay/Ears") {}

interface Hex {
  readonly url: string
  readonly token: string
  readonly model: string
}

const Ready = Schema.fromJsonString(Schema.Struct({ url: Schema.String, token: Schema.String }))
const Discovery = Schema.fromJsonString(Schema.Struct({ port: Schema.Number, token: Schema.String }))
const Model = Schema.Struct({ id: Schema.String, installed: Schema.Boolean })
const Models = Schema.Union([Schema.Array(Model), Schema.Struct({ models: Schema.Array(Model) })])
const Heard = Schema.Struct({ transcript: Schema.String })
const Progress = Schema.fromJsonString(Schema.Struct({
  type: Schema.String,
  downloadedBytes: Schema.optionalKey(Schema.Number),
  totalBytes: Schema.optionalKey(Schema.Number),
  message: Schema.optionalKey(Schema.String)
}))

const make = Effect.gen(function*() {
  const http = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk)
  const files = yield* FileSystem.FileSystem
  const status = yield* Ref.make<Status>({ state: "starting", text: "Hex is starting" })
  const setStatus = (next: Status) => Ref.set(status, next)
  const current = yield* Ref.make<Option.Option<Hex>>(Option.none())
  const { language, model } = config.hex

  const models = (url: string, token: string) =>
    http.execute(HttpClientRequest.get(`${url}/models?language=${language}`).pipe(HttpClientRequest.bearerToken(token))).pipe(
      Effect.flatMap(HttpClientResponse.schemaBodyJson(Models)),
      Effect.map((found) => "models" in found ? found.models : found)
    )

  /** The Hex app the user already runs, if it is open and has a model. */
  const runningApp = Effect.gen(function*() {
    const { port, token } = yield* files.readFileString(config.hex.discovery).pipe(Effect.flatMap(Schema.decodeEffect(Discovery)))
    const url = `http://127.0.0.1:${port}`
    const installed = (yield* models(url, token)).filter((m) => m.installed)
    const chosen = installed.find((m) => m.id === model) ?? installed[0]
    return chosen === undefined ? Option.none<Hex>() : Option.some<Hex>({ url, token, model: chosen.id })
  }).pipe(Effect.timeout("3 seconds"), Effect.catch(() => Effect.succeed(Option.none<Hex>())))

  const ownService = Effect.gen(function*() {
    yield* files.makeDirectory(config.hex.dataDir, { recursive: true })
    const service = yield* LineProcess.open(config.hex.command, ["service", "--embedded"], {
      cwd: config.emptyDir,
      env: { XDG_DATA_HOME: config.hex.dataDir }
    })
    const { token, url } = yield* service.next.pipe(Effect.timeout("15 seconds"), Effect.flatMap(Schema.decodeEffect(Ready)))
    const prepare = HttpClientRequest.post(`${url}/models/${model}/prepare?language=${language}`).pipe(
      HttpClientRequest.bearerToken(token),
      HttpClientRequest.bodyUint8Array(new Uint8Array(0))
    )
    const response = yield* http.execute(prepare)
    yield* response.stream.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.filter((line) => line.startsWith("data: ")),
      Stream.mapEffect((line) => Schema.decodeEffect(Progress)(line.slice(6))),
      Stream.runForEach((step) =>
        step.type === "error"
          ? Effect.fail(new EarsError({ message: step.message ?? "Hex could not load its speech model." }))
          : setStatus({
            state: "starting",
            text: step.type === "downloading" && step.totalBytes
              ? `Hex is downloading its speech model · ${Math.round(100 * (step.downloadedBytes ?? 0) / step.totalBytes)}%`
              : "Hex is loading its speech model"
          })
      )
    )
    return { url, token, model }
  })

  yield* Effect.gen(function*() {
    const app = yield* runningApp
    const hex = Option.isSome(app) ? app.value : yield* ownService
    yield* Ref.set(current, Option.some(hex))
    yield* setStatus({ state: "ready", text: Option.isSome(app) ? "Hex app · on this computer" : "Hex · on this computer" })
  }).pipe(
    Effect.catch((error) =>
      Effect.logWarning("Hex did not start", error).pipe(
        Effect.andThen(setStatus({ state: "failed", text: "Hex did not start. You can still type." }))
      )
    ),
    Effect.forkScoped
  )

  const hear = Effect.fn("Ears.hear")(function*(wav: Uint8Array) {
    const hex = yield* Ref.get(current)
    if (Option.isNone(hex)) return yield* new EarsError({ message: (yield* Ref.get(status)).text })
    const { model, token, url } = hex.value
    const request = HttpClientRequest.post(`${url}/transcriptions?model=${encodeURIComponent(model)}&language=${language}`).pipe(
      HttpClientRequest.bearerToken(token),
      HttpClientRequest.bodyUint8Array(wav, "audio/wav")
    )
    const { transcript } = yield* http.execute(request).pipe(
      Effect.flatMap(HttpClientResponse.schemaBodyJson(Heard)),
      Effect.timeout("30 seconds"),
      Effect.tapError((error) => Effect.logWarning("Hex could not transcribe", error)),
      Effect.mapError(() => new EarsError({ message: "Hex could not read that recording. Try again." }))
    )
    return transcript.trim()
  })

  return Ears.of({ status: Ref.get(status), hear })
})

export const layer = Layer.effect(Ears, make)
