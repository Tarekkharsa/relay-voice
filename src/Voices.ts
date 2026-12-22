export const voices = [
  { id: "af_heart", label: "Heart · American woman" },
  { id: "af_bella", label: "Bella · American woman" },
  { id: "af_nicole", label: "Nicole · American woman" },
  { id: "am_michael", label: "Michael · American man" },
  { id: "am_fenrir", label: "Fenrir · American man" },
  { id: "am_puck", label: "Puck · American man" },
  { id: "bf_emma", label: "Emma · British woman" },
  { id: "bm_george", label: "George · British man" },
  { id: "bm_fable", label: "Fable · British man" }
] as const

/** The voice of GPT-Live that sounds most like it. Live voices cannot be the same ones. */
const alike: Record<string, string> = {
  af_heart: "marin", af_bella: "gleam", af_nicole: "delta", am_michael: "meridian", am_fenrir: "cinder", am_puck: "beacon",
  bf_emma: "halo", bm_george: "vesper", bm_fable: "ripple"
}
export const liveVoice = (id: string): string => alike[id] ?? "marin"

export const pickVoice = (id: string | undefined): string => voices.some((v) => v.id === id) ? id! : "af_heart"
/**
 * Live voices have no setting for speed. They follow words, and OpenAI's guide for them says which ones help. So the
 * user's number becomes the nearest of these.
 */
export const paces = [
  { upTo: 0.85, label: "Slow", words: "Speak slowly and deliberately, clearly slower than in a normal conversation, with short pauses." },
  { upTo: 1.05, label: "Normal", words: "Speak at a calm, natural pace." },
  { upTo: 1.25, label: "Brisk", words: "Speak a little faster than in a normal conversation, efficiently and without long pauses." },
  { upTo: 1.45, label: "Fast", words: "Speak fast: clearly faster than in a normal conversation, with almost no pauses." },
  { upTo: 2, label: "Very fast", words: "Speak at your fastest clear, fluent pace, with no pauses, like somebody who has only a minute." }
] as const
export const paceOf = (speed: number) => paces.find(({ upTo }) => speed <= upTo) ?? paces[4]

export const pickSpeed = (speed: number | undefined): number => Math.min(1.6, Math.max(0.7, speed ?? 1.1))
