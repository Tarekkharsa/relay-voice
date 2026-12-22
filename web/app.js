// Relay's call widget: a face, its sound, and a few round buttons. Everything else is in T3 Code.
const parts = {}
/** Found once, because the window can move into its own floating window during a call. */
const $ = (id) => (parts[id] ??= document.getElementById(id))
const el = (tag, props = {}, ...children) => {
  const { attrs = {}, ...rest } = props
  const node = Object.assign(document.createElement(tag), rest)
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value)
  node.append(...children.filter((child) => child !== null && child !== undefined))
  return node
}

/** Show a thread in T3 Code. The Mac app opens it. A web page may not, so there it is one click. */
const openThread = (address) => {
  if (app) return app.postMessage({ open: address })
  say("It is ready. ", true, el("a", { href: address, textContent: "Open the thread in T3 Code" }))
}

const api = async (method, path, body) => {
  const response = await fetch(path, {
    method,
    headers: { "x-relay": "1", ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  const text = await response.text()
  const data = text === "" ? undefined : JSON.parse(text)
  if (!response.ok) throw new Error(data?.message ?? "Relay could not do that.")
  return data
}

let state = null
let current = localStorage.getItem("relay.contact") ?? "atlas"
/** The live call, or null: { contactId, you, bot, since, muted, working, … } */
let phone = null
/** The hold-to-talk exchange going on, or null: { contactId, you, bot, abort } */
let live = null

/** What the notice says now. */
let told = ""
const say = (text, good = false, ...more) => {
  told = text
  $("notice").replaceChildren(el("span", {}, text, ...more), el("button", { type: "button", textContent: "×", onclick: () => { say(""); if (state) render() }, attrs: { "aria-label": "Close this message" } }))
  $("notice").hidden = text === ""
  $("notice").classList.toggle("good", good)
  if (small) fit()
}
const attempt = async (work) => { try { await work() } catch (error) { say(error.message) } await refresh() }

// ------------------------------------------------------------------------------------------- faces
const colours = ["#8f5bff", "#f79a1c", "#f2457c", "#1fc08d", "#3d8bff", "#f2603a"]
const bodies = [
  '<path d="M11 50C11 24 28 11 50 11S89 24 89 50V65Q89 87 66 87H34Q11 87 11 65Z"/>',
  '<path d="M13 57Q9 46 18 35L36 14Q50 1 64 14L82 35Q91 46 87 57L78 76Q74 86 62 86H38Q26 86 22 76Z"/>',
  '<path d="M50 15C67 -1 84 16 81 32C102 41 98 62 84 68Q84 94 55 87Q36 101 22 81Q0 73 11 51Q3 32 24 26Q30 5 50 15Z"/>',
  '<path d="M8 57C8 34 22 13 50 13S92 34 92 57Q93 80 78 82Q69 93 56 86Q43 97 29 85Q8 85 8 57Z"/>',
  '<path d="M14 41L17 11Q18 5 24 10L41 21H59L76 10Q82 5 83 11L86 41Q100 86 50 88Q0 86 14 41Z"/>',
  '<rect x="9" y="14" width="82" height="73" rx="25"/>'
]
const face = (index) => {
  const holder = el("span", { className: "face" })
  holder.innerHTML = `<svg aria-hidden="true" viewBox="0 0 100 100"><g fill="${colours[index % 6]}">${bodies[index % 6]}</g><g class="eyes" fill="#1b1622"><rect x="33" y="38" width="10" height="24" rx="5"/><rect x="57" y="38" width="10" height="24" rx="5"/></g></svg>`
  return holder
}

// ----------------------------------------------------------------------------------------- drawing
const drawn = {}
/** Redraw a part only when its data changed, so focus and open menus are never lost. */
const draw = (id, data, build) => {
  const key = JSON.stringify(data)
  if (drawn[id] === key) return
  drawn[id] = key
  $(id).replaceChildren(...build())
}
const person = () => state.contacts.find((c) => c.id === current) ?? state.contacts[0]

/** The newest result the user has seen from each bot, on this device. */
const seen = JSON.parse(localStorage.getItem("relay.seen") ?? "{}")
const look = (id) => {
  const last = state.latest[id]?.at ?? ""
  if (seen[id] !== last && !document.hidden) { seen[id] = last; localStorage.setItem("relay.seen", JSON.stringify(seen)) }
}
const isNew = (id) => id !== current && state.latest[id]?.kind === "work" && state.latest[id].at > (seen[id] ?? "")

/** The first paragraph, without markdown. The whole answer is in the bot's thread. */
const short = (text) => text.split(/\n\s*\n/)[0].replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`#]+/g, "").replace(/([.!?])(?=[A-Z])/g, "$1 ").trim()
const clock = (since) => { const s = Math.floor((Date.now() - since) / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` }

/** What the page in T3 Code's panel asked this small window to do, when this is that window: see `popOut`. */
const asks = (() => { try { return window.opener?.relayAsks } catch { return undefined } })()
/** Relay's own Mac app. Its window is this page, and it moves, sizes and hides the window for us. See `mac/Relay.swift`. */
const app = window.webkit?.messageHandlers?.relay
const small = asks !== undefined || app !== undefined
/**
 * Inside T3 Code's own browser panel. It is a plain Chromium without a brand. The panel belongs to one thread, so
 * from there Relay opens a small window of its own that stays above all of T3 Code.
 */
const inT3 = !small && navigator.userAgentData !== undefined && !navigator.userAgentData.brands.some(({ brand }) => /Google Chrome|Microsoft Edge|Brave|Opera|Vivaldi/.test(brand))
if (small) document.documentElement.className = `floating small${app ? " app" : ""}`
/** What is open under the widget: "bots", "said", "settings" or nothing. */
let panel = small ? null : "bots"
const show = (wanted) => {
  looking = null
  if (state.t3.state === "ready") pass = null
  panel = wanted
  if ($("notice").classList.contains("good")) say("")
  render()
  fit()
}

// --------------------------------------------------------------------------------------- needs you
/** Threads the user put aside on this device, by the id of what they wanted. */
let aside = JSON.parse(localStorage.getItem("relay.aside") ?? "[]")
const putAside = (ids) => { aside = ids; localStorage.setItem("relay.aside", JSON.stringify(ids)) }
/** The one on the card, and the one the user answers with the free voice. */
let shown = null, about = null
const needs = () => state.needs.filter((need) => !aside.includes(need.id))
const happened = { question: "has a question", approval: "needs your OK", failed: "did not work", done: "is done" }
const headline = (need) => `${need.title} ${happened[need.kind]}`
const answer = (need, value) => attempt(async () => {
  await api("POST", "/api/needs", { id: need.id, answer: value })
  const sent = `Sent. ${need.title} goes on.`
  say(sent, true)
  setTimeout(() => { if (told === sent) { say(""); render() } }, 4000)
})
/** In a call the bot starts with it. With the free voice, it is read aloud, and the next words are about it. */
const talkAbout = async (need) => {
  if (state.calls.state === "ready") {
    if (await popOut(need.id)) return
    await float()
    return dial(need.id)
  }
  about = need.id
  render()
  await preview(person().voice, person().speed, need.id)
}
const card = (need, at, count) => {
  const [question] = need.questions, free = state.calls.state !== "ready"
  const easy = !need.locked && need.questions.length === 1 && !question.several && question.options.length <= 4 ? question.options : []
  const open = need.address && el(app ? "button" : "a", { className: need.kind === "approval" || need.locked ? "main" : "quiet", textContent: "Open in T3 Code",
    ...(app ? { type: "button", onclick: () => openThread(need.address) } : { href: need.address }) })
  return [
    el("div", { className: "row" },
      el("b", { textContent: headline(need) }),
      count > 1 ? el("button", { type: "button", className: "plain", textContent: `${at + 1} of ${count} ›`, onclick: () => { shown = needs()[(at + 1) % count].id; about = null; render() }, attrs: { "aria-label": `Next of ${count}` } }) : null,
      el("button", { type: "button", className: "plain aside", textContent: "×", title: "Put aside", onclick: () => { putAside([...aside, need.id]); about = null; render() }, attrs: { "aria-label": "Put aside" } })),
    el("p", { textContent: need.text }),
    need.questions.length > 1 ? note(`And ${need.questions.length - 1} more. Answer them all in one go.`) : null,
    need.computer ? note(`On ${need.computer}`) : null,
    easy.length ? el("div", { className: "options" }, ...easy.map((option) => el("button", { type: "button", className: "quiet", textContent: option.label, title: option.description ?? "", onclick: () => answer(need, option.value) }))) : null,
    need.kind === "question" && need.locked ? note("This thread has more access than Relay, so answer it in T3 Code. Or choose Full access in the settings.") : null,
    about === need.id ? note("Hold the microphone and say what you want.") : null,
    el("div", { className: "options" },
      need.kind === "approval" || about === need.id || (need.kind === "question" && need.locked) || (free && state.ears.state !== "ready") ? null
        : el("button", { type: "button", className: "main", textContent: need.kind === "question" ? "Answer by voice" : "Talk about it", onclick: () => talkAbout(need) }),
      open || null)
  ].filter(Boolean)
}

const render = () => {
  const who = person(), at = state.contacts.indexOf(who), works = state.t3.state === "ready", calls = state.calls.state === "ready"
  current = who.id
  if (panel === "said" || phone) look(who.id)
  draw("who", [at], () => [face(at)])
  $("app").style.setProperty("--bot", colours[at % 6])
  $("name").textContent = who.name
  $("status").textContent = told && floating && !small ? told // That window has no room for the notice itself.
    : holding ? "Listening…" : live ? "Thinking…" : phone ? "Calling…" : state.busy[who.id] ? `${state.busy[who.id]}…` : calls ? who.role : state.ears.state !== "ready" ? state.ears.text : state.voice.state === "starting" ? state.voice.text : about ? "Hold to answer" : "Hold to talk"
  $("app").classList.toggle("oncall", phone !== null && phone.since > 0)
  $("app").classList.toggle("busy", state.busy[who.id] !== undefined)
  for (const id of ["who", "bots"]) $(id).classList.toggle("new", state.contacts.some((c) => isNew(c.id)))
  $("call").hidden = !calls && !phone
  $("call").classList.toggle("end", phone !== null)
  $("call").setAttribute("aria-label", phone ? "Hang up" : `Call ${who.name}`)
  $("call").title = phone ? "Hang up" : `Call ${who.name}`
  $("mic").hidden = calls && !phone
  $("mic").classList.toggle("talk", !calls && !phone)
  $("mic").classList.toggle("muted", phone?.muted ?? false)
  $("mic").title = !phone ? "Hold to talk" : phone.muted ? "Unmute" : "Mute"
  $("mic").setAttribute("aria-label", $("mic").title)
  draw("setup", [!works && pass], () => !works && pass
    ? [pass.code ? el("span", {}, "Your sign-in code is ", el("b", { textContent: pass.code }), ". Paste it in T3 Code, choose Auto or Full access, then press Approve.")
      : el("span", { textContent: "T3 Code asks for a sign-in code. In T3 Code on this computer, choose Settings → Sharing & access → Create link, and copy the code." }), openT3(pass)]
    : [el("span", { textContent: "Your bots work in T3 Code" }), el("button", { type: "button", className: "main", textContent: "Connect", onclick: () => connect() })])
  $("setup").hidden = works || phone !== null || (floating !== null && !small)
  // One card, only while nothing else is going on. In the small window it makes room for an open panel.
  const waiting = needs(), turn = Math.max(0, waiting.findIndex(({ id }) => id === shown)), need = waiting[turn]
  $("needs").hidden = !need || !works || phone !== null || (small && panel !== null) || (floating !== null && !small)
  if (!$("needs").hidden) draw("needs", [need, turn, waiting.length, about, state.calls.state, state.ears.state], () => card(need, turn, waiting.length))
  if (need && $("needs").hidden && !phone && !live && !holding && !told && !state.busy[who.id]) $("status").textContent = headline(need)
  $("sheet").hidden = panel === null
  $("who").setAttribute("aria-expanded", String(panel !== null))
  for (const [button, name] of [["bots", "bots"], ["chat", "said"], ["gear", "settings"]]) $(button).setAttribute("aria-pressed", String(panel === name))
  $("title").textContent = { bots: "Bots", said: who.name, settings: "Settings" }[panel] ?? ""
  $("status").title = $("status").textContent
  document.documentElement.classList.toggle("away", out)
  if (panel) draw("panel", [panel, ...panels[panel].data(who, works, calls)], () => panels[panel].build(who, works, calls).filter(Boolean))
  if (small) fit()
}

const panels = {
  bots: {
    data: () => [state.contacts.map((c) => [c.id, c.name, c.role, isNew(c.id)]), current, state.busy, floating !== null, phone !== null],
    build: () => [
      ...state.contacts.map((c, i) =>
        el("button", { type: "button", className: `bot${state.busy[c.id] ? " busy" : ""}`, onclick: () => choose(c.id), attrs: { "aria-current": String(c.id === current) } },
          face(i), el("span", {}, el("b", { textContent: c.name }), el("small", { textContent: state.busy[c.id] ? `${state.busy[c.id]}…` : isNew(c.id) ? "Has a new result" : c.role })), isNew(c.id) ? el("i") : null)),
      el("div", { className: "row ends" }, el("small", { textContent: "Need another one? Ask Kit." }), small && !phone ? link("Hide Relay", hide) : null),
      touch || floating || inT3 ? null : el("button", { type: "button", className: "plain", textContent: "Use on phone", onclick: carry })
    ]
  },
  said: {
    data: (who, works, calls) => [who.name, talkOf(who), state.results[who.id]?.text, who.desk?.link, state.busy[who.id], calls],
    build: (who, works, calls) => [
      ...talkOf(who).filter(([, text]) => text.trim() && (text !== state.results[who.id]?.text || resultOf(who).length === 0)).map(([from, text]) => el("p", { className: from, textContent: short(text) })),
      ...resultOf(who),
      talkOf(who).length === 0 ? el("p", { className: "bot", textContent: `${calls ? "Call" : "Hold the microphone"} and say: “${{ atlas: "What needs my attention?", kit: "Make me a writing coach." }[who.id] ?? "Hi, what can you do?"}”` }) : null,
      state.busy[who.id] ? el("div", { className: "work" }, el("span", { textContent: `${state.busy[who.id]}…` }), el("button", { type: "button", className: "quiet", textContent: "Stop", onclick: () => attempt(() => api("POST", `/api/contacts/${who.id}/stop`)) })) : null,
      who.desk?.link && !inT3 && !small ? el("a", { href: who.desk.link, target: "_blank", rel: "noreferrer", textContent: `Open ${who.name} in T3 Code` }) : null
    ]
  },
  settings: {
    // Only what is shown, so a bot at work never empties a half-typed key.
    data: (who, works) => [who.id, who.name, who.voice, who.speed, works, state.calls, state.key, ticket, pass, state.t3.access, tab(), floating && !small && told],
    build: (who, works) => settings(who, works, tab())
  }
}
/** The newest written answer, whole, when there is more of it than the user heard. */
const resultOf = (who) => {
  const text = state.results[who.id]?.text ?? "", shown = el("div", { className: "result", textContent: text.replace(/\*\*|`/g, "").replace(/^#+ /gm, "").replace(/^(\s*)[-*] /gm, "$1• ") })
  if (text === "" || (short(text) === text.trim() && talkOf(who).some(([, said]) => said === text))) return []
  const copy = el("button", { type: "button", className: "quiet", textContent: "Copy", onclick: async () => {
    copy.textContent = await navigator.clipboard.writeText(text).then(() => "Copied", () => "Select the text to copy it")
  } })
  return [el("div", { className: "row ends" }, el("small", { textContent: "Last result" }), copy), shown]
}
const tab = () => looking ?? state.calls.way ?? "local"
const talkOf = (who) => {
  const talk = phone ?? (live?.contactId === who.id ? live : null), last = state.latest[who.id]
  return talk ? [["you", talk.you], ["bot", talk.bot]] : last ? [[last.from, last.text]] : []
}

const link = (textContent, onclick) => el("button", { type: "button", className: "plain", textContent, onclick })
const note = (...words) => el("small", {}, ...words)
/** The way of talking the user is looking at. It counts only once it is turned on. */
let looking = null
/**
 * The way to T3 Code's page, for a user who needs a code there. Only the click itself may copy in Safari. The page opens
 * next to this one, so the code stays readable. Inside T3 Code it takes this one's place, so there the copy comes first.
 */
const openT3 = ({ url, code }) =>
  el("a", { className: "main", href: url, target: inT3 ? "" : "_blank", textContent: code ? "Copy code and open T3 Code" : "Open T3 Code",
    onclick: async (event) => {
      if (!code) return
      if (inT3) event.preventDefault()
      const copied = await (navigator.clipboard?.writeText(code) ?? Promise.reject()).then(() => true, () => false)
      if (!inT3) return
      if (copied) return location.assign(url)
      code = undefined // The next click only opens the page.
      say("Copy the code above yourself first. Then press the button again.")
    } })
/** T3 Code's page and the code to paste there, while the user connects or gives the bots more access. */
let pass = null
const connect = (access) => attempt(async () => {
  say("")
  const { browser, url, code } = await api("POST", "/api/t3", { ...(access ? { access } : {}), ...(app ? { inBrowser: true } : {}) })
  pass = url ? { url, code } : null
  if (!browser) return
  await goOnInBrowser({ to: "t3", ...(access ? { access } : {}) })
})
/** Signing in and pasting a key belong in the real browser. Relay's page there takes the step by itself. */
const goOnInBrowser = async (step) => {
  await api("POST", "/api/go-on", step)
  app.postMessage({ browser: true })
  say("Go on in your browser.", true)
}
const levels = { "approval-required": "Ask first", "auto-accept-edits": "Edit files", auto: "Auto", "full-access": "Full access" }
const access = () => {
  const now = pass ? "full-access" : state.t3.access
  const choice = el("select", { onchange: async () => { pass = null; await connect(choice.value); choice.value = pass ? "full-access" : state.t3.access } },
    ...Object.entries(levels).filter(([id]) => id === now || id === "auto" || id === "full-access").map(([value, textContent]) => el("option", { value, textContent })))
  choice.value = now
  return [
    el("label", { className: "row" }, el("span", { textContent: "Access" }), choice),
    now === "full-access" ? note("With full access, your bots can write to and stop every thread, link computers, and run commands without asking. They also read web pages, so choose it only if you accept that risk.")
      : note("Your bots cannot write to threads that have full access."),
    ...(!pass ? [] : [
      note("T3 Code has to allow this once. Paste this code there: ", el("b", { textContent: pass.code ?? "" }), ", choose ", el("b", { textContent: "Full access" }), ", then press Approve."),
      openT3(pass)])
  ]
}
/** OpenAI's page and the code to type there, while the user signs in for the ChatGPT way. */
let ticket = null
const pick = (way) => {
  looking = way
  ticket = null
  say("")
  const { calls, key } = state
  if (way === "openai" && calls.way !== way && key) return turnOn(way)
  render()
}
const turnOn = (way, choice = {}) => attempt(async () => {
  say("")
  const { account, url, code } = await api("POST", "/api/live", { way, ...choice })
  ticket = account ? { account } : null
  if (!url) return
  if (app) return goOnInBrowser({ to: way })
  ticket = { url, code, copied: await navigator.clipboard.writeText(code).then(() => true, () => false) }
})
const ways = {
  local: {
    label: "Free",
    build: (on) => [
      note("Runs on this computer and costs nothing. Hold the microphone to talk."),
      on ? null : el("button", { type: "button", className: "main", textContent: "Turn off live calls", onclick: () => attempt(() => api("DELETE", "/api/live")) })]
  },
  chatgpt: {
    label: "ChatGPT",
    build: (on) => {
      if (on) return [note(`Live calls on ${state.calls.text}, through your Codex. Experimental.`)]
      if (ticket?.account) return [
        note("Your Codex is signed in as ", el("b", { textContent: ticket.account }), ". Calls count toward that plan. For another account, sign in to Codex with it first."),
        el("button", { type: "button", className: "main", textContent: "Use this account", onclick: () => turnOn("chatgpt", { account: ticket.account }) })]
      if (ticket) return [
        note(ticket.copied ? "Code copied: " : "Type this code there: ", el("b", { textContent: ticket.code }), ". Sign in with the account that should pay. If the code is refused, allow device codes in ChatGPT → Settings → Security."),
        el("a", { className: "main", href: ticket.url, target: "_blank", rel: "noreferrer", textContent: "Open ChatGPT" })]
      return [
        note("Live calls on the plan your Codex is signed in with. Experimental: OpenAI has not said if other apps may do this."),
        el("button", { type: "button", className: "main", textContent: "Use my ChatGPT plan", onclick: () => turnOn("chatgpt") })]
    }
  },
  openai: {
    label: "API key",
    build: (on) => {
      if (on) return [note(`Live calls on ${state.calls.text}, about $0.05 a minute. `, link("Remove key", () => confirm("Remove the key from Relay? It keeps working at OpenAI.") && attempt(async () => { looking = null; await api("DELETE", "/api/live/key") })))]
      // The Mac app's small window cannot paste.
      if (app) return [note("Live calls, about $0.05 a minute, billed by OpenAI. Add your key once, in the browser."), el("button", { type: "button", className: "main", textContent: "Add my key", onclick: () => attempt(() => goOnInBrowser({ to: "openai" })) })]
      const key = el("input", { type: "password", placeholder: "sk-…", required: true, autocomplete: "off", spellcheck: false, attrs: { "aria-label": "OpenAI API key" } })
      return [
        el("form", { className: "row", onsubmit: (e) => { e.preventDefault(); turnOn("openai", { key: key.value }) } }, key, el("button", { className: "main", textContent: "Save" })),
        note("Live calls, about $0.05 a minute, billed by OpenAI. Only your own Relay keeps the key. ", el("a", { href: "https://platform.openai.com/api-keys", target: "_blank", rel: "noreferrer", textContent: "Get a key" }))]
    }
  }
}
const settings = (who, works, now) => {
  const { way = "local", state: ready } = state.calls, on = now === way && (way === "local" || ready === "ready"), live = way !== "local" && ready === "ready"
  const change = (value) => attempt(() => api("PATCH", `/api/contacts/${who.id}`, value))
  const times = (speed) => `${Number(speed).toFixed(2)}×`
  const shown = el("output", { textContent: times(who.speed) })
  const speed = el("input", {
    type: "range", min: 0.7, max: 1.6, step: 0.05, value: who.speed,
    oninput: () => { shown.textContent = times(speed.value) },
    onchange: () => { change({ speed: Number(speed.value) }); if (!live) preview(who.voice, speed.value) }
  })
  const voice = el("select", { onchange: () => { change({ voice: voice.value }); if (!live) preview(voice.value, who.speed) } }, ...state.voices.map((v) => el("option", { value: v.id, textContent: v.label })))
  voice.value = who.voice
  return [
    el("div", { className: "tabs", attrs: { role: "group", "aria-label": "How you talk" } }, ...Object.entries(ways).map(([id, { label }]) =>
      el("button", { type: "button", textContent: label, onclick: () => pick(id), attrs: { "aria-pressed": String(id === now) } }))),
    ...(now === way && way !== "local" && ready === "failed" ? [note(`${state.calls.text}.`)] : []),
    floating && !small && told ? el("small", { className: $("notice").classList.contains("good") ? "good" : "bad", textContent: told }) : null,
    ...ways[now].build(on),
    el("hr"),
    live && way === "chatgpt" ? null : el("label", { className: "row" }, el("span", { textContent: "Voice" }), voice),
    el("label", { className: "row" }, el("span", { textContent: "Speed" }), speed, shown),
    el("hr"),
    ...(works ? access() : []),
    el("div", { className: "row ends" },
      works ? link("Disconnect T3 Code", () => confirm("Disconnect T3 Code? Your bots keep their threads but can only talk.") && attempt(() => api("DELETE", "/api/t3"))) : app ? link("Connect T3 Code", () => connect()) : null,
      ["atlas", "kit"].includes(who.id) ? null : link(`Remove ${who.name}`, () => confirm(`Remove ${who.name}? The thread moves to Settled in T3 Code.`) && attempt(() => api("DELETE", `/api/contacts/${who.id}`))),
      el("small", { textContent: `Relay ${state.version}` }))
  ]
}

/** The last moments of sound, newest on the right. Bright is the bot, faint is you. */
const bars = [...document.querySelectorAll("#wave i")]
let sound = bars.map(() => [0, false])
const drawWave = (loud, bot) => {
  sound = [...sound.slice(1), [loud, bot]]
  sound.forEach(([size, bot], i) => { bars[i].style.height = `${Math.max(2, Math.min(1, size) * 20)}px`; bars[i].style.opacity = bot ? 1 : 0.4 })
}

/** The version this page belongs to, and how many times in a row Relay did not answer. */
let version, missed = 0
/** Never in the middle of something. The floating window of a web page would close. */
const mayReload = () => !phone && !live && !holding && !pass && !ticket && (small || !floating) && !document.querySelector("input[type=password]")?.value
const refresh = async () => {
  try {
    const before = state?.t3
    state = await api("GET", "/api/state")
    if (missed) say("")
    missed = 0
    if (aside.some((id) => !state.needs.some((need) => need.id === id))) putAside(aside.filter((id) => state.needs.some((need) => need.id === id)))
    if (about && !state.needs.some((need) => need.id === about)) about = null
    app?.postMessage({ waiting: needs().length })
    version ??= state.version
    if (version !== state.version && mayReload()) return location.reload()
    // The user approved it on T3 Code's page, which was another tab or another browser.
    if (before && (before.state !== state.t3.state || before.access !== state.t3.access)) {
      pass = null
      if ($("notice").classList.contains("good")) say("")
    }
    if (inT3) await findPill()
    render()
  } catch (error) {
    missed++
    // An update takes a few seconds, so one missed answer says nothing.
    if (missed > 1 || !state) say("Relay is not running. If it does not come back by itself, run this in a terminal: relay start")
    if (!(error instanceof TypeError)) console.error(error)
  }
}

const choose = (id) => {
  if (id === current) return
  hush()
  current = id
  localStorage.setItem("relay.contact", id)
  say("")
  render()
  if (phone) dial() // Choosing someone during a call moves the call to them.
}

// --------------------------------------------------------------------------------- other places to use it
/** A phone or tablet, where a code to scan makes no sense. */
const touch = matchMedia("(hover: none) and (pointer: coarse)").matches
const carry = () => attempt(async () => {
  const { url, code } = await api("POST", "/api/phone")
  const picture = el("div", { className: "code" })
  picture.innerHTML = code // SVG drawn by Relay itself
  $("phone").replaceChildren(
    el("h2", { textContent: "Scan this with your phone" }), picture,
    el("a", { href: url, textContent: url.replace("https://", "") }),
    el("p", { textContent: "Then tap Share → Add to Home Screen. Your phone needs Tailscale, signed in as you." }),
    el("form", { method: "dialog" }, el("button", { className: "quiet", textContent: "Close" })))
  $("phone").showModal()
})
/** The widget in its own small window above all others, such as T3 Code. The page behind it must stay open. */
let floating = small ? window : null
const size = { width: 280, height: 44 }
/** The Mac app's pill is only this wide while nothing is open under it. */
const narrow = 184
/**
 * The same idea inside T3 Code, whose desktop app lets a page open a small window without a frame, above the app. There
 * is only one, whichever thread asks: it holds a lock while it is open, and every Relay page reaches it over a channel.
 */
let out = false
const pill = new BroadcastChannel("relay")
const findPill = async () => { out = inT3 && (await navigator.locks.query()).held.some(({ name }) => name === "relay.pill") }
const popOut = async (from, dial = true) => {
  if (!inT3) return false
  await findPill()
  const ask = { id: current, from, dial }
  if (out) { pill.postMessage(ask); return true }
  window.relayAsks = ask
  // Where the user left it, but always on this screen: the other one may be unplugged by now.
  const { availLeft: x, availTop: y, availWidth, availHeight } = screen
  const spot = JSON.parse(localStorage.getItem("relay.spot") ?? "null") ?? [Infinity, y + 72]
  const left = Math.max(x, Math.min(spot[0], x + availWidth - 304)), top = Math.max(y, Math.min(spot[1], y + availHeight - 120))
  out = window.open("/", "relay", `popup,width=${size.width},height=${size.height},left=${left},top=${top},frame=false,alwaysOnTop=true,transparent=true,resizable=false,fullscreenable=false,title=Relay`) !== null
  if (out) localStorage.setItem("relay.pill", "open")
  render()
  return out
}
const obey = ({ id, from, dial: wanted }) => {
  if (state.contacts.some((c) => c.id === id)) current = id
  render()
  if (wanted) dial(from)
  if (asks) asks.dial = false // so it does not call again when this window loads again
}
if (small) {
  navigator.locks.request("relay.pill", () => new Promise(() => {}))
  pill.onmessage = ({ data }) => { window.focus(); if (data) obey(data) }
  if (!app) addEventListener("pagehide", () => localStorage.setItem("relay.spot", JSON.stringify([screenX, screenY])))
}
/** Where the mouse went down. The Mac's window follows the mouse, so only the place on the screen tells a drag from a click. */
let grab = null
if (app) $("pill").addEventListener("pointerdown", (e) => {
  if (e.button !== 0 || e.target.closest("#mic,#call")) return
  grab = [e.screenX, e.screenY]
  app.postMessage({ drag: true })
})
const dragged = (e) => grab !== null && e.detail > 0 && Math.hypot(e.screenX - grab[0], e.screenY - grab[1]) > 3
/** On purpose, so it stays away. Otherwise the next Relay page in T3 Code brings it back. */
const hide = () => { if (app) return app.postMessage({ hide: true }); localStorage.removeItem("relay.pill"); window.close() }
addEventListener("click", () => out && pill.postMessage(null))
const float = async () => {
  if (floating || touch || inT3 || !("documentPictureInPicture" in window)) return
  try {
    floating = await documentPictureInPicture.requestWindow(size)
  } catch { return } // Some browsers have it but refuse it. The widget then simply stays in the page.
  const { document: other } = floating
  // The rules themselves, not a link to them, so the widget never shows up unstyled.
  other.head.append(el("style", { textContent: [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules]).map((rule) => rule.cssText).join("\n") }))
  other.documentElement.lang = "en"
  other.documentElement.className = "floating"
  other.title = "Relay"
  other.body.append($("app"))
  panel = null
  render()
  floating.addEventListener("keydown", keyDown)
  floating.addEventListener("keyup", keyUp)
  floating.addEventListener("pagehide", () => { floating = null; document.body.prepend($("app")); panel = phone ? "said" : "bots"; render() })
}
/** Room for what is open under the pill. Browsers allow this only right after a click. */
const fit = () => {
  if (!floating) return
  const under = small ? [$("notice"), $("setup"), $("needs")].filter((part) => !part.hidden) : []
  const open = panel !== null || under.length > 0, width = app && !open ? narrow : size.width
  $("app").classList.toggle("open", open) // First the width, because the heights depend on it.
  const parts = under.map((part) => part.offsetHeight + 6)
  if (panel !== null) parts.push($("bar").offsetHeight + $("panel").scrollHeight + 8)
  const height = Math.min(460, parts.reduce((sum, part) => sum + part, size.height))
  if (small && innerHeight === height && innerWidth === width) return
  if (app) return app.postMessage({ width, height })
  try { floating.resizeTo(width + floating.outerWidth - floating.innerWidth, height + floating.outerHeight - floating.innerHeight) } catch {}
}
// Chrome may float the widget by itself when the user leaves this tab during a call.
try { navigator.mediaSession.setActionHandler("enterpictureinpicture", () => { if (phone) float() }) } catch {}
$("who").onclick = $("middle").onclick = (e) => state && !dragged(e) && show(panel === null ? "bots" : null)
$("close").onclick = () => state && show(null)
$("bots").onclick = () => state && show("bots")
$("chat").onclick = () => state && show("said")
$("gear").onclick = () => state && show("settings")
// ------------------------------------------------------------------------------------------- sound
let audio
const speaker = () => (audio ??= new AudioContext())
let playing = [], playAt = 0
const speaking = (on) => $("app").classList.toggle("speaking", on)
const play = async (bytes) => {
  const context = speaker()
  await context.resume()
  const buffer = await context.decodeAudioData(bytes)
  const source = new AudioBufferSourceNode(context, { buffer })
  source.connect(context.destination)
  playAt = Math.max(playAt, context.currentTime + 0.02)
  source.start(playAt)
  playAt += buffer.duration + 0.09
  playing.push(source)
  speaking(true)
  source.onended = () => { playing = playing.filter((s) => s !== source); if (!playing.length) speaking(false) }
}
const hush = () => {
  live?.abort.abort()
  for (const source of playing) source.stop()
  playing = []
  playAt = 0
  speaking(false)
}
const preview = async (voice, speed, need) => {
  if (state.voice.state !== "ready") return
  hush()
  const response = await fetch(`/api/preview?voice=${voice}&speed=${speed}${need ? `&need=${encodeURIComponent(need)}` : ""}`)
  if (response.ok) await play(await response.arrayBuffer())
}
/** Live news from Relay: one JSON object per line. */
const news = async (path, request, onEvent) => {
  const response = await fetch(path, request)
  if (!response.ok) throw new Error("Relay did not accept that.")
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let rest = ""
  while (true) {
    const { done, value } = await reader.read()
    if (done) return
    const lines = (rest + value).split("\n")
    rest = lines.pop()
    for (const line of lines) await onEvent(JSON.parse(line))
  }
}

// --------------------------------------------------------------------------------------- live calls
const level = (stream) => {
  const node = speaker().createAnalyser(), samples = new Float32Array(node.fftSize)
  speaker().createMediaStreamSource(stream).connect(node)
  return () => { node.getFloatTimeDomainData(samples); return Math.sqrt(samples.reduce((sum, x) => sum + x * x, 0) / samples.length) }
}
const hangUp = (why = "") => {
  if (!phone) return
  const old = phone
  phone = null
  old.abort.abort()
  old.pc.close()
  for (const track of old.mic?.getTracks() ?? []) track.stop()
  clearInterval(old.watch)
  $("line").srcObject = null
  app?.postMessage({ call: false })
  speaking(false)
  for (const _ of bars) drawWave(0, false)
  if (why) say(why)
  refresh()
}
/** `from` is a Call button in a T3 Code thread, or a thread that waits. The bot then knows what that thread is about. */
const dial = async (from = "") => {
  hangUp()
  hush()
  say("")
  const mine = { contactId: current, you: "", bot: "", done: {}, since: 0, news: Date.now(), muted: false, abort: new AbortController(), pc: new RTCPeerConnection() }
  phone = mine
  app?.postMessage({ call: true })
  panel = floating || panel === null ? null : "said"
  render()
  try {
    if (!navigator.mediaDevices) throw new Error("The browser only allows the microphone on localhost or https.")
    speaker().resume()
    const { pc } = mine
    mine.mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
    if (phone !== mine) return mine.mic.getTracks().forEach((track) => track.stop())
    pc.addTrack(mine.mic.getAudioTracks()[0], mine.mic)
    pc.createDataChannel("oai-events") // The voice service expects this channel, but Relay reads the words on the server.
    const mineLevel = level(mine.mic)
    let theirs = () => 0
    pc.ontrack = ({ streams: [stream] }) => { $("line").srcObject = stream; theirs = level(stream) } // An audio element, so echo cancellation works.
    pc.onconnectionstatechange = () => {
      if (phone !== mine) return
      if (pc.connectionState === "connected" && mine.since === 0) { mine.since = Date.now(); render() }
      if (pc.connectionState === "failed") hangUp("The connection dropped. Call again.")
    }
    let quiet = 0
    mine.watch = setInterval(() => {
      // Relay says something every ten seconds. Without it nobody would end the call, and the call costs money.
      if (Date.now() - mine.news > 30_000) return hangUp("Relay stopped answering, so the call ended.")
      const loud = theirs()
      quiet = loud > 0.008 ? 0 : quiet + 1
      speaking(quiet < 6)
      const you = mine.muted ? 0 : mineLevel()
      drawWave(Math.max(loud, you) * 7, loud >= you && loud > 0.008)
    }, 80)
    await pc.setLocalDescription(await pc.createOffer())
    await new Promise((ready) => {
      const check = () => pc.iceGatheringState === "complete" && ready()
      pc.onicegatheringstatechange = check
      check()
      setTimeout(ready, 1500)
    })
    const path = `/api/contacts/${mine.contactId}/call${from === "" ? "" : `?from=${encodeURIComponent(from)}`}`
    await news(path, { method: "POST", headers: { "x-relay": "1", "content-type": "application/sdp" }, body: pc.localDescription.sdp, signal: mine.abort.signal }, async (event) => {
      if (phone !== mine) return
      mine.news = Date.now()
      if (event.type === "answer") await pc.setRemoteDescription({ type: "answer", sdp: event.sdp })
      if (event.type === "words") {
        if (mine.done[event.from] !== false) mine[event.from] = ""
        mine[event.from] += event.text
        mine.done[event.from] = false
      }
      if (event.type === "line") { mine[event.from] = event.text; mine.done[event.from] = true }
      if (event.type === "created" || event.type === "work" || event.type === "working") await refresh()
      if (event.type === "open") openThread(event.address)
      if (event.type === "transfer") { await refresh(); return choose(event.contactId) }
      if (event.type === "fault") say(event.text)
      if (event.type === "ended") return hangUp(event.text)
      if (phone === mine) render()
    })
    if (phone === mine) hangUp("The call ended.")
  } catch (error) {
    if (error.name !== "AbortError" && phone === mine) hangUp(micProblem(error))
  }
}
const mute = () => {
  if (!phone) return
  phone.muted = !phone.muted
  for (const track of phone.mic?.getAudioTracks() ?? []) track.enabled = !phone.muted
  render()
}
$("call").onclick = async () => {
  if (!state) return
  if (phone) return hangUp()
  // The free way has no calls, but the Mac app's shortcut presses this button too: once to talk, once more to send.
  if (state.calls.state !== "ready") return holding ? release() : listen()
  if (await popOut()) return
  await float()
  dial()
}

// ------------------------------------------------------------------------- hold to talk, the free way
const recorder = URL.createObjectURL(new Blob([`registerProcessor("tap", class extends AudioWorkletProcessor {
  process([input]) { if (input[0]) this.port.postMessage(input[0].slice()); return true } })`], { type: "text/javascript" }))
let mic = null, holding = false

const wav = (chunks) => {
  const count = chunks.reduce((sum, c) => sum + c.length, 0)
  const view = new DataView(new ArrayBuffer(44 + count * 2))
  const word = (at, text) => [...text].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)))
  word(0, "RIFF"); view.setUint32(4, 36 + count * 2, true); word(8, "WAVEfmt "); view.setUint32(16, 16, true)
  view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, 16000, true); view.setUint32(28, 32000, true)
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); word(36, "data"); view.setUint32(40, count * 2, true)
  let at = 44
  for (const chunk of chunks) for (const s of chunk) { view.setInt16(at, Math.max(-1, Math.min(1, s)) * 32767, true); at += 2 }
  return view.buffer
}

const micProblem = (error) => error.name === "NotAllowedError" ? "Allow the microphone for this page, then try again." : error.name === "NotFoundError" ? "No microphone was found." : error.message

const exchange = async (body) => {
  const mine = { contactId: current, you: "", bot: "…", abort: new AbortController() }
  live = mine
  const from = about ? `?from=${encodeURIComponent(about)}` : ""
  render()
  try {
    let order = Promise.resolve()
    await news(`/api/contacts/${current}/turn${from}`, { method: "POST", headers: { "x-relay": "1", "content-type": "audio/wav" }, body, signal: mine.abort.signal }, async (event) => {
      if (event.type === "heard") mine.you = event.text
      if (event.type === "say") {
        mine.bot = `${mine.bot} ${event.text}`.replace(/^…/, "").trim()
        if (event.audio) { const bytes = Uint8Array.from(atob(event.audio), (c) => c.charCodeAt(0)); order = order.then(() => live === mine && play(bytes.buffer)) }
      }
      if (event.type === "created") await refresh()
      if (event.type === "open") openThread(event.address)
      if (event.type === "transfer") return choose(event.contactId)
      if (event.type === "fault") say(event.text)
      if (live === mine) render()
    })
    await order
  } catch (error) {
    if (error.name !== "AbortError") say(error.message)
  } finally {
    if (live === mine) live = null
    await refresh()
  }
}
const listen = async () => {
  if (holding || !state || phone) return
  holding = true
  hush()
  say("")
  $("mic").classList.add("on")
  render()
  try {
    if (state.ears.state !== "ready") { holding = false; idle(); return say(state.ears.state === "failed" ? state.ears.text : "Speech is still loading. The widget shows how far it is.", state.ears.state !== "failed") }
    if (!navigator.mediaDevices) throw new Error("The browser only allows the microphone on localhost or https.")
    speaker().resume()
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } })
    const context = new AudioContext({ sampleRate: 16000 }) // the browser resamples for us
    await context.audioWorklet.addModule(recorder)
    const tap = new AudioWorkletNode(context, "tap"), chunks = []
    tap.port.onmessage = ({ data }) => {
      chunks.push(data)
      $("mic").style.setProperty("--level", Math.min(1, Math.sqrt(data.reduce((s, x) => s + x * x, 0) / data.length) * 9))
    }
    context.createMediaStreamSource(stream).connect(tap)
    mic = { stream, context, chunks }
    if (!holding) release()
  } catch (error) {
    holding = false
    idle()
    say(micProblem(error))
  }
}
const idle = () => { $("mic").classList.remove("on"); if (state) render() }
const release = async () => {
  holding = false
  idle()
  if (!mic) return
  const { stream, context, chunks } = mic
  mic = null
  await new Promise((r) => setTimeout(r, 120)) // keep the end of the last word
  for (const track of stream.getTracks()) track.stop()
  context.close()
  const seconds = chunks.reduce((sum, c) => sum + c.length, 0) / 16000
  if (seconds < 0.35) return say("Keep holding while you speak.")
  exchange(wav(chunks))
}

const hold = $("mic")
hold.onpointerdown = (e) => { if (phone || !state) return; hold.setPointerCapture(e.pointerId); listen() }
hold.onpointerup = hold.onpointercancel = () => holding && release()
hold.onclick = () => mute()
hold.oncontextmenu = (e) => e.preventDefault()
const busyKey = (target) => target.closest?.("input,select,dialog") || (target.closest?.("button,a,summary") && target !== hold)
const keyDown = (e) => {
  if (e.code === "Escape") { if (playing.length || live) hush(); else if (small && panel) show(null) }
  if (e.code !== "Space" || !state || busyKey(e.target)) return
  e.preventDefault()
  if (e.repeat) return
  if (phone) mute()
  else if (state.calls.state !== "ready") listen()
}
const keyUp = (e) => { if (e.code === "Space" && holding) { e.preventDefault(); release() } }
addEventListener("keydown", keyDown)
addEventListener("keyup", keyUp)
addEventListener("blur", () => holding && release())

// ------------------------------------------------------------------------------------------- start
await refresh()
const asked = new URLSearchParams(location.search)
if (asked.size) history.replaceState(null, "", "/") // so a reload does not call again
if (asked.has("t3") && state) say(`T3 Code is connected. What your bots may do: ${levels[state.t3.access] ?? "Auto"}.`, true)
if (asked.has("problem")) say(asked.get("problem"))
if (state && asked.has("call") && state.contacts.some((c) => c.id === asked.get("call"))) {
  current = asked.get("call")
  localStorage.setItem("relay.contact", current)
  render()
  // Only a Call button that Relay itself made may call at once. Any other page can send the user here too.
  const id = asked.get("from"), from = id && (await api("GET", `/api/invitations/${encodeURIComponent(id)}`)).known ? id : undefined
  const wanted = from !== undefined && state.calls.state === "ready"
  if (!(await popOut(from, wanted)) && wanted) dial(from)
} else if (state && inT3 && localStorage.getItem("relay.pill")) popOut(undefined, false)
if (state && asks) obey(asks)
if (state?.goOn && !app && !inT3) {
  const { to, access } = state.goOn
  await api("DELETE", "/api/go-on")
  if (to !== "t3" || state.t3.state === "ready") panel = "settings"
  if (to !== "t3") looking = to
  if (to === "t3") await connect(access)
  else if (to === "chatgpt") await turnOn(to)
  else render()
}
const keepUp = async () => { await refresh(); setTimeout(keepUp, state && Object.keys(state.busy).length ? 1200 : 3000) }
setTimeout(keepUp, 3000)
