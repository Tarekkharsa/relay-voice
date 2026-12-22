/** Settings with working defaults. Override any of them with an environment variable. */
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { delimiter, dirname, join } from "node:path"

const root = join(import.meta.dirname, "..")
const env = process.env
/** The desktop app of T3 Code always keeps its command here. Only some computers also have it in their PATH. */
const t3App = join(homedir(), ".t3", "bin", "t3")
const t3InPath = (env.PATH ?? "").split(delimiter).some((folder) => folder !== "" && existsSync(join(folder, "t3")))
/** A command, found every time, because the user can install it while Relay runs. */
export const inPath = (name: string): string | undefined =>
  [...(env.PATH ?? "").split(delimiter), join(homedir(), ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin"].filter((folder) => folder !== "").map((folder) => join(folder, name)).find((file) => existsSync(file))
/** agent-desktop by Vercel Labs, which sees the screen and uses the apps on it. */
const screenVersion = "1.4.1"
const screenFile = ({
  "darwin-arm64": ["aarch64-apple-darwin", "2954c39e95c9091092f3a7422be3c996cb272022dcc4e1bbe4ebb2263f61c038"],
  "linux-x64": ["x86_64-unknown-linux-gnu", "c23fe4e4bcc59dc3775482a623c73c7984c62b2f8dd0ffdec0a92e6bebff6605"],
  "linux-arm64": ["aarch64-unknown-linux-gnu", "f249f9fe0ed4018eca51803b10d59a97daf9187c18c86d6b7d395b39f7dadc06"]
} as Record<string, [string, string] | undefined>)[`${process.platform}-${process.arch}`]
const savedFile = env.RELAY_FILE ?? join(root, "data", "relay.json")

export const config = {
  root,
  version: String(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version),
  port: Number(env.RELAY_PORT ?? 4820),
  savedFile,
  /** What happened lately. Only you can read this file. */
  journalFile: savedFile.replace(/\.json$/, "") + ".activity.jsonl",
  /** Relay's own sign-in to T3 Code. Only you can read this file. */
  t3KeyFile: savedFile.replace(/\.json$/, "") + ".t3-key",
  /** The user's own OpenAI key for live voice, if they gave one. Only you can read this file. */
  openAiKeyFile: savedFile.replace(/\.json$/, "") + ".openai-key",
  openAiUrl: env.RELAY_OPENAI_URL ?? "https://api.openai.com/v1",
  openAiModel: env.RELAY_OPENAI_MODEL ?? "gpt-live-1.2",
  emptyDir: join(root, "data", "empty"),
  modelsDir: join(root, "vendor", "models"),
  screen: {
    version: screenVersion,
    /** Add one when ScreenGate.ts changes, so that bots do not go on with the old one in their lasting threads. */
    gate: 1,
    /** Next to what Relay remembers, so an update keeps it and `relay uninstall` takes it away. */
    folder: join(dirname(savedFile), "extras", "agent-desktop"),
    file: screenFile === undefined ? undefined : {
      url: `${env.RELAY_SCREEN_KIT ?? `https://github.com/vercel-labs/agent-desktop/releases/download/v${screenVersion}`}/agent-desktop-v${screenVersion}-${screenFile[0]}.tar.gz`,
      sum: screenFile[1]
    }
  },
  codex: {
    command: env.RELAY_CODEX ?? "codex",
    model: env.RELAY_CODEX_MODEL ?? "gpt-6-luna",
    /** Its own app for using the apps on a Mac. The ChatGPT app puts it here. */
    screen: join(env.CODEX_HOME ?? join(homedir(), ".codex"), "computer-use", "Codex Computer Use.app")
  },
  t3: env.RELAY_T3 ?? (!t3InPath && existsSync(t3App) ? t3App : "t3"),
  /** Where T3 Code listens on this computer. */
  t3Url: env.RELAY_T3_URL ?? "http://127.0.0.1:3773",
  /** The folder where the bots work. It becomes one project in T3 Code, with one thread for each bot. */
  home: env.RELAY_HOME ?? join(homedir(), "Relay"),
  /** How often to look for answers from desks nobody is waiting for. */
  deskSeconds: Number(env.RELAY_DESK_SECONDS ?? 4),
  /** A thread that worked at least this long tells the user when it is done, and for how long it does. */
  longSeconds: Number(env.RELAY_LONG_SECONDS ?? 60),
  doneMinutes: Number(env.RELAY_DONE_MINUTES ?? 30),
  /** The model behind each brain when a bot has a T3 thread. */
  desks: {
    claude: { instanceId: "claudeAgent", model: env.RELAY_DESK_CLAUDE ?? "claude-sonnet-5-5", options: { effort: "low" } },
    chatgpt: { instanceId: "codex", model: env.RELAY_DESK_CHATGPT ?? "gpt-6.2-sol", options: { reasoningEffort: "low" } }
  },
  /** Where the newest installer is. Relay looks there a few times a day, unless RELAY_UPDATES is "off". */
  installer: env.RELAY_INSTALLER ?? "https://raw.githubusercontent.com/Tarekkharsa/relay-voice/main/install.sh",
  /** Only an installed Relay updates itself, never a developer's own copy. */
  updates: env.RELAY_UPDATES !== "off" && root === join(homedir(), ".relay", "app"),
  tailscale: env.RELAY_TAILSCALE ?? "tailscale",
  /** A live call nobody speaks on ends by itself, so an open microphone is never forgotten. */
  quietMinutes: Number(env.RELAY_QUIET_MINUTES ?? 15),
  hex: {
    command: env.RELAY_HEX ?? join(root, "vendor", "hex"),
    dataDir: join(root, "vendor", "hex-data"),
    discovery: join(env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "hex", "local-api.json"),
    model: env.RELAY_HEX_MODEL ?? "parakeet_unified_en",
    language: env.RELAY_HEX_LANGUAGE ?? "en"
  }
} as const
