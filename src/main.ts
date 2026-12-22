import { NodeHttpClient, NodeRuntime, NodeServices } from "@effect/platform-node"
import { Effect, Layer } from "effect"
import * as Away from "./Away.ts"
import * as Bots from "./Bots.ts"
import * as BotTools from "./BotTools.ts"
import * as Calls from "./Calls.ts"
import { config } from "./Config.ts"
import * as Door from "./Door.ts"
import * as Ears from "./Ears.ts"
import * as Integrations from "./Integrations.ts"
import * as Journal from "./Journal.ts"
import * as Mornings from "./Mornings.ts"
import * as Needs from "./Needs.ts"
import * as Plug from "./Plug.ts"
import * as Relay from "./Relay.ts"
import * as Server from "./Server.ts"
import * as Store from "./Store.ts"
import * as T3 from "./T3.ts"
import * as Team from "./Team.ts"
import * as Update from "./Update.ts"
import * as Voice from "./Voice.ts"

/** Swap a vendor by replacing one line here. Nothing else in Relay changes. */
const Engines = Layer.mergeAll(
  Calls.layer, // Live calls: a ChatGPT plan or an OpenAI key, off until the user picks one
  Ears.layer, //  Hold to talk, the default: Hex
  Voice.layer, // Kokoro
  Team.layer, //  T3 Code: a thread for each bot, where it works
  Needs.layer //  T3 Code: the user's threads that wait for them
)

const App = Server.layer.pipe(
  Layer.provide([Door.layer, Plug.layer, BotTools.layer]),
  Layer.provide([Away.layer, Integrations.layer, Mornings.layer, Update.layer]),
  Layer.provide(Relay.layer),
  Layer.provide(Bots.layer),
  Layer.provide(Engines),
  Layer.provide([Store.layer, T3.layer, Journal.layer]),
  Layer.provide([NodeServices.layer, NodeHttpClient.layerUndici])
)

Layer.launch(App).pipe(
  (run) => Effect.andThen(Effect.logInfo(`Relay is on http://localhost:${config.port}`), run),
  NodeRuntime.runMain
)
