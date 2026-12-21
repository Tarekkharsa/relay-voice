// Checks that the Hex that setup.sh installed starts on this kind of computer. It needs no speech model.
import { spawn } from "node:child_process"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
const hex = spawn(join(import.meta.dirname, "..", "vendor", "hex"), ["service", "--embedded"], { env: { ...process.env, XDG_DATA_HOME: mkdtempSync(join(tmpdir(), "hex-")) }, stdio: ["pipe", "pipe", "inherit"] })
const end = (code, text) => { console.log(text); hex.kill(); process.exit(code) }
hex.on("error", (error) => end(1, `Hex did not start: ${error.message}`))
hex.on("exit", (code) => end(1, `Hex stopped with ${code}`))
hex.stdout.once("data", (line) => end(JSON.parse(line).type === "ready" ? 0 : 1, "Hex is ready"))
setTimeout(() => end(1, "Hex was too slow"), 20_000)
