/**
 * Who may come in. The user's own programs on this computer, and the owner's own devices on their Tailscale network. Tailscale tells
 * Relay which person is calling, and removes that header when somebody tries to send it themselves.
 */
import { Context, Effect, Layer, Schema } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { config } from "./Config.ts"
import type { Peer } from "./Peer.ts"

export interface Knock {
  readonly host: string
  readonly origin: string | undefined
  /** The Tailscale person, when the request came through `tailscale serve`. */
  readonly person: string | undefined
  readonly peer: Peer
}

export class Door extends Context.Service<Door, {
  readonly allows: (knock: Knock) => boolean
}>()("relay/Door") {}

const TailscaleStatus = Schema.fromJsonString(Schema.Struct({
  Self: Schema.Struct({ DNSName: Schema.String, UserID: Schema.Number }),
  User: Schema.Record(Schema.String, Schema.Struct({ LoginName: Schema.String }))
}))

/** `away` is this computer's Tailscale name and its owner. Without it, only this computer may come in. */
export const allows = (away: { readonly name: string; readonly owner: string } | undefined) => ({ host, origin, peer, person }: Knock): boolean => {
  if (peer === "other") return false
  // The host check stops DNS rebinding. The origin check stops other websites open in the same browser.
  if (/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)) return peer !== "unknown" && (origin === undefined || origin === `http://${host}`)
  return away !== undefined &&
    host.replace(/:\d+$/, "") === away.name &&
    person === away.owner &&
    (origin === undefined || origin === `https://${host}`)
}

export const layer = Layer.effect(
  Door,
  Effect.gen(function*() {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const away = yield* spawner.string(ChildProcess.make(config.tailscale, ["status", "--json"])).pipe(
      Effect.flatMap(Schema.decodeEffect(TailscaleStatus)),
      Effect.map(({ Self, User }) => ({ name: Self.DNSName.replace(/\.$/, ""), owner: User[String(Self.UserID)]?.LoginName ?? "" })),
      Effect.filterOrFail((found) => found.name !== "" && found.owner !== ""),
      Effect.timeout("5 seconds"),
      Effect.orElseSucceed(() => undefined)
    )
    return Door.of({ allows: allows(away) })
  })
)
