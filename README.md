# Relay

**Call an AI on the phone, and it does the work in [T3 Code](https://github.com/pingdotgg/t3code) while you talk.**

![Relay during a call](docs/widget.png)

Say "open a thread that fixes the login bug". Relay asks what it needs to know, starts the thread in the right project,
opens it on your screen and tells you when it is done. Relay holds only the call. Typing, results, models and approvals
stay in T3 Code.

- **Free voice by default.** It runs on your own computer. No account, and your voice never leaves it.
- **Your own subscriptions.** The work runs in your T3 Code, with the Claude or Codex you already use there.
- **Your own keys.** Relay ships with none, shares none and never asks for a password. See [Sign-ins](#sign-ins).
- **Small, and every part can be replaced.** One [Effect](https://effect.website) service for each part.

> [!NOTE]
> Relay is an early, unofficial project. It is not made or approved by T3 Tools, OpenAI or Anthropic.

## Set it up

You need Linux or a Mac with Apple silicon, [Node](https://nodejs.org) 24 or newer, [pnpm](https://pnpm.io/installation),
and T3 Code running on the same computer. On Windows, use WSL. Relay and its speech models take about 2 GB.

```sh
git clone https://github.com/Tarekkharsa/relay-voice.git
cd relay-voice
./setup.sh   # first time only
pnpm start   # then open http://localhost:4820
```

1. Press **Connect T3 Code**. T3 Code opens, and a one-time code is copied for you.
2. Paste the code and press **Approve**. Keep the level "Auto".
3. Hold the microphone and say "What needs my attention?".

The first start downloads the speech models. The widget shows how far it is.

If Relay cannot find the `t3` command, or your T3 Code uses another port, see `src/Config.ts`.

## Three ways to talk

<img src="docs/settings.png" alt="The settings: Free, ChatGPT or API key" width="400">

Pick one in the settings. You can change it any time.

| | Free | ChatGPT | API key |
|---|---|---|---|
| How you talk | Hold the microphone | A live call. You can interrupt. | A live call. You can interrupt. |
| Uses | [Hex](https://github.com/anomalyco/hex) and [Kokoro](https://huggingface.co/hexgrad/Kokoro-82M) | ChatGPT voice, through your own Codex | OpenAI's [GPT-Live API](https://developers.openai.com/api/docs/guides/live) |
| Costs | Nothing | Counts toward your ChatGPT plan | About $0.05 a minute, billed by OpenAI |
| Your voice goes to | Nobody | OpenAI | OpenAI |
| Official way | Yes | No, experimental | Yes |

**ChatGPT** uses an experimental part of Codex, so a Codex update can break it. OpenAI has not said whether other apps may
use it this way. Nobody can promise that your account is safe, so it is your choice. The settings show which account pays.
Check that it is the right one, for example not the one from work.

**API key** needs a key from [your OpenAI account](https://platform.openai.com/api-keys). Make one only for Relay, in a
project with a spending limit. A call that stays quiet for 15 minutes ends by itself. This way is new and has been tested
only with a stand-in for OpenAI, so please [report](https://github.com/Tarekkharsa/relay-voice/issues) what you see.

## Sign-ins

Everybody runs their own Relay with their own accounts. There is no Relay account and no Relay server.

| What | How | Where the key is |
|---|---|---|
| Relay → T3 Code | T3 Code's own page for outside apps. Relay gets a key of its own, for 30 days. | `data/` on your computer, readable only by you |
| The bots' work | The sign-ins you already have in T3 Code | T3 Code. Relay never sees them. |
| Live calls with ChatGPT | Your own Codex and its ChatGPT sign-in | Codex. Relay never sees it. |
| Live calls with an API key | The key you paste in the settings | `data/` on your computer, readable only by you |
| Your phone or laptop → Relay | Tailscale. Only devices signed in as you get in. | Nothing is saved |

To keep your accounts safe:

- Do not share one Relay, or one account, between people. Do not switch accounts to get around limits.
- Relay uses only the OpenAI key you give it. It ignores any other key it could find on your computer.
- Never share the `data` folder. Git ignores it.
- Do you want to sell or host something built on Relay? The rules are different then. Read
  [Anthropic's](https://code.claude.com/docs/en/legal-and-compliance) and
  [OpenAI's](https://developers.openai.com/siwc/token-sharing-open-source) first.

Stop Relay's access any time in the settings, or in T3 Code under Settings → Sharing & access.

## The widget

| Press | What happens |
|---|---|
| Face | Choose another bot |
| Settings | The way to talk, voice, speed, and disconnect T3 Code |
| Chat bubble | What was just said, and the link to the bot's thread |
| Microphone | Hold it to talk. In a live call: mute. |
| Green or red phone | Call or hang up, with ChatGPT or an API key |

You can also say "stop that", "call Kit" or "hang up", and tell Atlas or Kit "make me a bot that …". If you leave while a
bot works, its answer waits behind the chat bubble. In Chrome and Edge the widget floats above your other windows during a
call.

## More places to use it

**Your phone or laptop:** press the bot's face, then **Use on phone**, and scan the code. The device needs Tailscale,
signed in as you.

**A Mac app:** the pill floats above every app and has an icon in the menu bar. In Terminal on the Mac, with the address
that **Use on phone** shows, or `http://localhost:4820` when Relay runs on that Mac:

```sh
curl -fsSL https://<address>/mac/install.sh | sh -s https://<address>
```

It builds the app on your Mac from one Swift file, `web/mac/Relay.swift`, with Apple's free build tools. The app uses the
Safari engine of macOS, so it is smaller than 1 MB. Run the line again to update. Control-Option-R calls or hangs up from
anywhere.

**A Call button inside T3 Code:** under Settings → Tools, add an MCP server named `relay` with the address
`http://127.0.0.1:4820/mcp`. Then say "call Atlas about this" in any new thread. The bot already knows what the thread is
about. To keep the call inside T3 Code, use its desktop app and choose Settings → Browser → Open links in → **T3 Code**.

## The parts

| Part | Uses |
|---|---|
| `Relay.ts` | The core: bots and calls. It knows no vendor. |
| `Team.ts`, `T3.ts` | T3 Code, with one lasting thread for each bot |
| `Ears.ts` | Hex, speech to text |
| `Voice.ts` | Kokoro, text to speech |
| `Calls.ts` | Live calls, with one file for each way: `ChatGptVoice.ts` and `OpenAiVoice.ts` |
| `Plug.ts` | The Call button inside T3 Code |
| `People.ts` | The first two bots, and the rules every bot gets |

`src/main.ts` picks each part in a single line. To replace one, write another layer for its service and change that line.
Other apps can read every action at `/openapi.json`. Settings are in `src/Config.ts`.

The bots work in `~/Relay`, one project in T3 Code. Each bot has one thread of its own there. It stays in T3 Code's
**Snoozed** list and comes back only when it needs you, so your list shows just the threads you asked for.

`pnpm check` checks the types. `pnpm test` runs the tests with stand-ins for Codex, OpenAI and T3 Code, so they need no account.

## Safety

- T3 Code enforces the access level you approved. With "Auto", it asks you in T3 Code about anything unusual.
- The rules tell bots to ask before they send, publish, merge, delete or buy. That is an instruction, not a lock.
- Relay listens on this computer only. Any program you run here can still reach it. Never use `tailscale funnel`.

## License

[MIT](LICENSE). Hex, Kokoro, Codex and T3 Code have their own licenses. `setup.sh` downloads Hex, and Relay downloads the
speech models. This repository contains none of them.
