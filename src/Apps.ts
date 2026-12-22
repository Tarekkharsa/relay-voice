/** Finds the apps on this computer. An app counts by its own id, not by its file's name, which the user can change. */
import { Effect, FileSystem } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { homedir } from "node:os"
import { join } from "node:path"
import { inPath } from "./Config.ts"

export interface App {
  /** What the user calls it. */
  readonly name: string
  /** Its bundle id on a Mac, and its usual file names there. */
  readonly id: string
  readonly files: ReadonlyArray<string>
  /** Its commands on Linux. */
  readonly commands: ReadonlyArray<string>
}

/** Where apps are: for everybody, for this user, and for other users as far as macOS lets us look. */
const homes = Effect.gen(function*() {
  const files = yield* FileSystem.FileSystem
  const users = yield* files.readDirectory("/Users").pipe(Effect.orElseSucceed(() => []))
  return [...new Set(["/Applications", join(homedir(), "Applications"), ...users.map((user) => join("/Users", user, "Applications"))])]
})

/** Whether the app is on this computer. `places` is for tests. */
export const isHere = Effect.fn("Apps.isHere")(function*(app: App, places?: ReadonlyArray<string>) {
  if (places === undefined && process.platform !== "darwin") return app.commands.some((command) => inPath(command) !== undefined)
  const files = yield* FileSystem.FileSystem
  for (const place of places ?? (yield* homes)) {
    for (const file of app.files) {
      // The id stands as plain text in both kinds of this file. ChatGPT.app, for example, has been two different apps.
      const about = yield* files.readFile(join(place, file, "Contents", "Info.plist")).pipe(Effect.orElseSucceed(() => new Uint8Array()))
      if (isApp(about, app.id)) return true
    }
  }
  if (places !== undefined) return false
  // Anywhere else, or with another name.
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const found = yield* spawner.string(ChildProcess.make("/usr/bin/mdfind", [`kMDItemCFBundleIdentifier == '${app.id}'`])).pipe(Effect.timeout("3 seconds"), Effect.orElseSucceed(() => ""))
  return found.split("\n").some((path) => path.endsWith(".app") && !path.includes("/.Trash/"))
})

/** com.google.Chrome is not com.google.Chrome.beta. Pure. */
export const isApp = (about: Uint8Array, id: string): boolean =>
  new RegExp(`(^|[^\\w.-])${id.replaceAll(".", "\\.")}($|[^\\w.-])`).test(Buffer.from(about).toString("latin1"))
