export const voices = [
  { id: "af_heart", label: "Heart · warm American woman" },
  { id: "af_bella", label: "Bella · lively American woman" },
  { id: "af_nicole", label: "Nicole · soft American woman" },
  { id: "am_michael", label: "Michael · calm American man" },
  { id: "am_fenrir", label: "Fenrir · deep American man" },
  { id: "am_puck", label: "Puck · playful American man" },
  { id: "bf_emma", label: "Emma · clear British woman" },
  { id: "bm_george", label: "George · steady British man" },
  { id: "bm_fable", label: "Fable · storytelling British man" }
] as const

export const pickVoice = (id: string | undefined): string => voices.some((v) => v.id === id) ? id! : "af_heart"
export const pickSpeed = (speed: number | undefined): number => Math.min(1.6, Math.max(0.7, speed ?? 1.1))
