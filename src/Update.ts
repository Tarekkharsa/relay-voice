/** Looks for a newer Relay, and installs it when the user presses the button. It never installs anything by itself. */
import { Context, Effect, Layer, Ref, Schema } from "effect"
import { HttpClient } from "effect/http"
import { spawn } from "node:child_process"
import { closeSync, openSync } from "node:fs"
import { join } from "node:path"
import { config } from "./Config.ts"
import type { Newer } from "./Domain.ts"

export class UpdateError extends Schema.TaggedError<UpdateError>()("UpdateError", { message: Schema.String }) {}

export class Update extends Context.Service<Update, {
  /** Nothing when this is the newest. */
  readonly newer: Effect.Effect<Newer | undefined>
  readonly install: Effect.Effect<void, UpdateError>
}>()("relay/Update") {}

const numbers = (version: string) => version.split(".").map(Number)
/** The version an installer brings, when it is newer than this one. Pure. */
export const newerIn = (installer: string, mine: string): string | undefined => {
  const version = /^\s*release=v(\d+\.\d+\.\d+)\s*$/m.exec(installer)?.[1]
  if (version === undefined) return undefined
  const [a, b] = [numbers(version), numbers(mine)], at = a.findIndex((n, i) => n !== b[i])
  return at !== -1 && a[at]! > b[at]! ? version : undefined
}

export const layer = Layer.effect(Update, Effect.gen(function*() {
  const http = yield* HttpClient.HttpClient
  const newer = yield* Ref.make<Newer | undefined>(undefined)

  const look = Effect.gen(function*() {
    if ((yield* Ref.get(newer))?.state === "installing") return
    const response = yield* http.get(config.installer).pipe(Effect.timeout("20 seconds"))
    if (response.status !== 200) return yield* new UpdateError({ message: "The newest version could not be read." })
    const text = yield* response.text
    const version = newerIn(text, config.version)
    if (version !== undefined) yield* Ref.set(newer, { version, state: "ready" as const })
  })
  // A computer that just started may not be online yet.
  const wait = look.pipe(Effect.match({ onFailure: () => "5 minutes" as const, onSuccess: () => "4 hours" as const }))
  if (config.updates) yield* wait.pipe(Effect.flatMap((time) => Effect.sleep(time)), Effect.forever, Effect.forkScoped)

  return Update.of({
    newer: Ref.get(newer),
    install: Effect.gen(function*() {
      const now = yield* Ref.get(newer)
      if (now === undefined) return yield* new UpdateError({ message: "This is the newest Relay already." })
      if (now.state === "installing") return
      yield* Ref.set(newer, { version: now.version, state: "installing" as const })
      yield* Effect.sync(() => {
        const log = openSync(join(config.root, "data", "update.log"), "w", 0o600), command = [join(config.root, "bin", "relay"), "update"]
        // The update stops this program and starts the new one, so it must live on without it. systemd ends everything
        // that a service started, except what systemd itself was asked to run.
        const service = process.platform === "linux" && process.env.INVOCATION_ID !== undefined
        const kept = Object.keys(process.env).filter((name) => name === "PATH" || name.startsWith("RELAY_")), env = { ...process.env, RELAY_QUIET: "1" }
        const child = service
          ? spawn("systemd-run", ["--user", "--collect", "--wait", "--pipe", ...[...kept, "RELAY_QUIET"].map((name) => `--setenv=${name}`), ...command], { env, detached: true, stdio: ["ignore", log, log] })
          : spawn(command[0]!, command.slice(1), { env, detached: true, stdio: ["ignore", log, log] })
        closeSync(log)
        const failed = () => Effect.runSync(Ref.set(newer, { version: now.version, state: "failed" as const }))
        // Still here to see the end means that nothing was replaced.
        child.on("error", failed).on("exit", failed).unref()
      })
    })
  })
}))
