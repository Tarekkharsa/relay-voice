/** The private addresses of this computer on the user's own Tailscale network, for their phone and laptop. */
import { Context, Effect, Layer, Schema } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { config } from "./Config.ts"

export class AwayError extends Schema.TaggedError<AwayError>()("AwayError", { message: Schema.String }) {}

export class Away extends Context.Service<Away, {
  /** The https address of something that listens on this port, if Tailscale already shares it. */
  readonly addressOf: (port: number) => Effect.Effect<string | undefined>
  /** Share Relay with the user's own devices. It never opens Relay to the internet. */
  readonly share: Effect.Effect<string, AwayError>
  readonly unshare: Effect.Effect<void>
}>()("relay/Away") {}

const Shared = Schema.fromJsonString(Schema.Struct({
  Web: Schema.optional(Schema.Record(Schema.String, Schema.Struct({
    Handlers: Schema.optional(Schema.Record(Schema.String, Schema.Struct({ Proxy: Schema.optional(Schema.String) })))
  })))
}))

export const layer = Layer.effect(
  Away,
  Effect.gen(function*() {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const tailscale = (...args: ReadonlyArray<string>) =>
      spawner.string(ChildProcess.make(config.tailscale, args, { stderr: "pipe" }), { includeStderr: true }).pipe(Effect.timeout("10 seconds"))
    const shared = tailscale("serve", "status", "--json").pipe(
      Effect.flatMap(Schema.decodeEffect(Shared)),
      Effect.map(({ Web = {} }) => Object.entries(Web).map(([address, { Handlers = {} }]) => ({ address, to: Handlers["/"]?.Proxy })))
    )
    const leadsTo = (port: number) => ({ to }: { to: string | undefined }) =>
      to !== undefined && new RegExp(`^https?://(localhost|127\\.0\\.0\\.1):${port}/?$`).test(to)
    const addressOf = (port: number) =>
      shared.pipe(
        Effect.map((all) => all.find(leadsTo(port))?.address),
        Effect.map((address) => address === undefined ? undefined : `https://${address.replace(/:443$/, "")}`),
        Effect.orElseSucceed(() => undefined)
      )
    return Away.of({
      addressOf,
      unshare: shared.pipe(
        Effect.flatMap((all) =>
          Effect.forEach(all.filter(leadsTo(config.port)), ({ address }) => tailscale("serve", `--https=${address.split(":")[1] ?? 443}`, "off"))
        ),
        Effect.ignore
      ),
      share: Effect.gen(function*() {
        const known = yield* addressOf(config.port)
        if (known !== undefined) return known
        const taken = yield* shared.pipe(
          Effect.mapError(() => new AwayError({ message: "Your phone reaches Relay through Tailscale, which is free. Install it on this computer and on your phone, sign in on both, then try again." }))
        )
        // Never replace something the user already shares.
        const port = [443, ...Array.from({ length: 20 }, (_, i) => 8443 + i)].find((p) => !taken.some(({ address }) => address.endsWith(`:${p}`)))
        const said = yield* tailscale("serve", "--bg", `--https=${port}`, `http://127.0.0.1:${config.port}`).pipe(Effect.orElseSucceed(() => ""))
        return (yield* addressOf(config.port)) ??
          (yield* new AwayError({ message: `Tailscale did not share Relay. ${said.trim().split("\n")[0]?.slice(0, 200) ?? ""}`.trim() }))
      })
    })
  })
)
