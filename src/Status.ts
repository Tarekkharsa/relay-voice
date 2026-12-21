import { Schema } from "effect"
/** Whether a local engine can be used yet, in words the user can read. */
export const Status = Schema.Struct({
  state: Schema.Literals(["off", "starting", "ready", "failed"]),
  text: Schema.String
})
export type Status = typeof Status.Type
