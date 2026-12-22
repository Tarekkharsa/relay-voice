# Relay

**Call an AI on the phone, and it does the work in [T3 Code](https://github.com/pingdotgg/t3code) while you talk.**

<img src="docs/widget.png" alt="Relay during a call" width="204">

Say "open a thread that fixes the login bug". Relay asks what it needs to know, starts the thread in the right project,
opens it on your screen and tells you when it is done. You can also type to it. The work itself, the models and the
approvals stay in T3 Code.

- **Free voice by default.** It runs on your own computer. No account, and your voice never leaves it.
- **It tells you who needs you.** When a thread has a question, you press once and answer by voice. See [Needs you](#needs-you).
- **Your own subscriptions.** The work runs in your T3 Code, with the Claude or Codex you already use there.
- **Your own keys.** Relay ships with none, shares none and never asks for a password. See [Sign-ins](#sign-ins).
- **Small, and every part can be replaced.** One [Effect](https://effect.website) service for each part.

> [!NOTE]
> Relay is an early, unofficial project. It is not made or approved by T3 Tools, OpenAI or Anthropic.

## Set it up

You need:

- **[T3 Code](https://github.com/pingdotgg/t3code), open, with Claude or Codex signed in.** That is where your bots work.
- **Linux, or a Mac with Apple silicon.** On Windows, use WSL.
- **About 2 GB of space**, mostly for the speech models.

```sh
curl -fsSL https://raw.githubusercontent.com/Tarekkharsa/relay-voice/main/install.sh | sh
```

Run this once, on the computer you use. It works with every computer that you
[linked in T3 Code](#more-places-to-use-it). Relay opens when it is ready. From then on it runs in the background and
starts with your computer, so there is no terminal to keep open. (Without systemd, as in some WSL setups, run
`relay start` after a restart.) On a Mac with Apple's build tools you also get the
[small app](#more-places-to-use-it).

Then, once:

1. Press **Connect**, then **Copy code and open T3 Code**.
2. Paste the code in T3 Code, choose **Auto** or **Full access**, and press **Approve**.
3. Hold the microphone and say "What needs my attention?".

The speech models download the first time, which takes a few minutes. The widget shows how far they are.

Relay uses your Node when it is 24 or newer, and gets its own when it is not. Everything is in `~/.relay`.

| Command | What it does |
|---|---|
| `relay` | Open Relay |
| `relay update` | Get the newest version. The **Update** button in Relay does the same. |
| `relay stop`, `relay start` | Turn it off and on |
| `relay log` | Show what went wrong |
| `relay uninstall` | Remove Relay, its settings and its keys |

If Relay cannot find `codex` or `t3`, run `relay start` in a terminal where they work. If your T3 Code uses another port, put
`RELAY_T3_URL=http://127.0.0.1:<port>` in `~/.relay/settings.env` and run `relay start`.

## Three ways to talk

<img src="docs/settings.png" alt="The settings: Free, ChatGPT or API key" width="300">

Pick one in the settings. You can change it any time.

| | Free | ChatGPT | API key |
|---|---|---|---|
| How you talk | Hold the microphone | A live call. You can interrupt. | A live call. You can interrupt. |
| Uses | [Hex](https://github.com/anomalyco/hex) and [Kokoro](https://huggingface.co/hexgrad/Kokoro-82M) | ChatGPT voice, through your own Codex | OpenAI's [GPT-Live API](https://developers.openai.com/api/docs/guides/live) |
| Costs | Nothing | Counts toward your ChatGPT plan | About $0.05 a minute, billed by OpenAI |
| Your voice goes to | Nobody | OpenAI | OpenAI |
| Official way | Yes | No, experimental | Yes |

**ChatGPT** uses an experimental part of Codex, so a Codex update can break it. OpenAI has not said whether other apps may
use it this way. Nobody can promise that your account is safe, so it is your choice. Relay shows you the account before it
uses it. Check that it is the right one, for example not the one from work.

**API key** needs a key from [your OpenAI account](https://platform.openai.com/api-keys). Make one only for Relay, in a
project with a spending limit. A call that stays quiet for 15 minutes ends by itself. This way is new and has been tested
only with a stand-in for OpenAI, so please [report](https://github.com/Tarekkharsa/relay-voice/issues) what you see.

### Claude with an API key

The bots can think with Claude on your own API key instead of a subscription. The key goes into T3 Code, so Relay never sees it:

1. Make a key in the [Claude Console](https://platform.claude.com/settings/keys).
2. In T3 Code, open **Settings → Providers → Claude → Environment → Variables**. Add `ANTHROPIC_API_KEY`, paste the key as the
   value, and mark it **Sensitive**.

Anthropic bills that key for what the bots do. Claude has no voice model in its API: it reads and writes text. So you always
hear one of the three ways above, and with **Free** only Claude does the thinking. An Anthropic key does not work under
**API key** in Relay's settings, because that one is for OpenAI's live voice.

## Sign-ins

Everybody installs their own Relay, on their own computer, with their own accounts. There is no Relay account and no
shared Relay server. Yours answers only your own user on this computer, and your own devices.

| What | How | Where the key is |
|---|---|---|
| Relay → T3 Code | T3 Code's own page for outside apps. Relay gets a key of its own, for 30 days. | `~/.relay/data` on your computer, readable only by you |
| The bots' work | The sign-ins you already have in T3 Code | T3 Code. Relay never sees them. |
| Live calls with ChatGPT | Your own Codex and its ChatGPT sign-in | Codex. Relay never sees it. |
| Live calls with an API key | The key you paste in the settings | `~/.relay/data` on your computer, readable only by you |
| Your phone or laptop → Relay | Tailscale. Only devices signed in as you get in. | Nothing is saved |

To keep your accounts safe:

- Do not share one Relay, or one account, between people. Do not switch accounts to get around limits.
- Relay uses only the OpenAI key you give it. It ignores any other key it could find on your computer.
- Never share the `data` folder.
- Do you want to sell or host something built on Relay? The rules are different then. Read
  [Anthropic's](https://code.claude.com/docs/en/legal-and-compliance) and
  [OpenAI's](https://developers.openai.com/siwc/token-sharing-open-source) first.

Stop Relay's access any time in the settings, or in T3 Code under Settings → Sharing & access.

## The widget

| Press | What happens |
|---|---|
| Face or name | Opens the panel, and closes it again |
| Bots, in the panel | Choose another bot |
| Chat bubble, in the panel | What was said, and a box to write instead of talk |
| Settings, in the panel | [Everything you can change](#make-it-yours) |
| Microphone | Hold it to talk. In a live call: mute. |
| Green or red phone | Call or hang up, with ChatGPT or an API key |

You can also say "stop that", "call Nora" or "close this call", and tell Atlas ["make me a bot that …"](#bots). If you leave while a
bot works, its answer waits behind the chat bubble. In Chrome and Edge the widget floats above your other windows during a
call.

While a bot talks, its words show under the widget, with the details below them. There you can:

- **Copy** a whole reply, or only one list or piece of code. When you ask a bot for text to paste, it is on your clipboard already.
- **Pin** a reply, so it stays at the top after the call.
- **Open** a thread in T3 Code: its name is a link.
- See what the bot does now, such as "Searching Slack", and press **Stop**.

## Make it yours

| In the settings | What you choose |
|---|---|
| Free, ChatGPT, API key | [How you talk](#three-ways-to-talk) |
| Voice, Speed | For each bot. A live voice has no exact speed, so there you choose from Slow to Very fast. It counts at once, also during a call. |
| T3 Code | [What your bots may do](#access), here and on each linked computer |
| Integrations | [What your bots can use](#integrations): your screen, your browser, your apps, and every tool in T3 Code |
| Morning brief | Off, or a time. Atlas then looks at your threads, and at your mail, chat and calendar when it can reach them. A card shows what matters, to read or to hear. It uses your Claude or ChatGPT plan once a day. |
| Look and notices | The size, if replies show by themselves, and which notices you get |
| Activity | What happened, how long it took and what failed |

The **activity** log helps when something goes wrong. It stays on your computer and never holds the words you say. **Copy a
report** leaves out the names of your threads, so you can put it in an
[issue](https://github.com/Tarekkharsa/relay-voice/issues). Or ask Atlas: "What went wrong in Relay today?"

A bot also remembers what you tell it, for example "always answer in German". Settings for the program itself go in
`~/.relay/settings.env`, such as `RELAY_UPDATES=off`, which stops the look for a new version every four hours.

## Bots

Relay starts with one bot, **Atlas**. Tell it who else you need, by voice or in the chat:

| You say | What happens |
|---|---|
| "Create a bot called Nora that helps with my English emails" | Atlas picks a voice and writes what Nora is told. A card shows it all. Say "yes", or press **Yes**. |
| "Nora should be stricter" | A card with the new instructions, and your yes |
| "Talk faster, and call yourself Max" | Done at once |
| "Delete Nora" | A card, and your yes |
| "Undo that" | The last change is taken back. Every change also has **Undo** in the settings, under **Activity**. |

Atlas can change every bot. Any other bot can change only itself, and always needs your yes. The yes goes to Relay and not
through the bot, so a bot cannot give it for you, and Relay keeps the last 30 changes. This guards against mistakes. It is
not a wall: a bot with full access can run any command on your computer, and Relay's own files are there too.

The first time, T3 Code has to allow Relay to add these tools, which needs [full access](#access) for Relay's key. Without
it, Atlas can still propose a new bot, and you still get the card.

## Needs you

Relay watches all your threads in T3 Code, also on linked computers. When one needs you, a card appears under the widget:

| The thread | You can |
|---|---|
| has a question | Pick an answer on the card, or press **Answer by voice** and say it in your own words |
| needs an approval | Open it in T3 Code. Relay never approves anything, because a voice can be misheard. |
| failed | Talk about it, for example "find out why and try again" |
| is done, after a minute or more of work | Hear the result, or open it |

Press × to put a card aside. During a live call, the bot tells you about new questions. You can also just ask "What needs me?".
The Mac app also sends a notification for each new card, and the number in the menu bar shows how many threads wait. To answer a thread that has full access, Relay needs
[full access](#access) too.

## Access

With "Auto", your bots cannot write to threads that have full access, and cannot link computers. To change
it, open the settings and choose **T3 Code → Access → Full access**. T3 Code asks you once: paste the code, choose **Full access**
there and approve. After that you can switch back and forth in the settings. A change counts from your next request.

A linked computer has an access of its own, and T3 Code uses the lower of the two. So for threads there, link it with **Full
access** too. The settings show each computer and what is missing.

Full access means that a bot can write to and stop every thread and run any command without asking. Bots also read web
pages, and a bad page can try to trick them. Choose it only if you accept that.

## Integrations

<img src="docs/integrations.png" alt="Integrations: your screen, Codex computer use, Claude in Chrome, your apps, and tools from T3 Code" width="300">

Your bots work with your code through T3 Code. Under **Settings → Integrations** you decide what else they can use. Each one
shows whether it is installed, and you can turn it on or off at any time. It counts only for your Relay bots, from their next
task. Your other agents in T3 Code keep what they had. The first change asks you to give Relay full access in T3 Code. Your
bots keep the [access](#access) you chose for them.

| | What bots can do | Comes from |
|---|---|---|
| Your screen | **Look only:** see a window when you ask, for example "what does this error mean?" **Look and use:** also click and type there | [agent-desktop](https://github.com/vercel-labs/agent-desktop) by Vercel Labs. Press **Install**. |
| Codex computer use | Also click and type in Mac apps, in the background. Only bots that run on ChatGPT. | [OpenAI](https://learn.chatgpt.com/docs/computer-use). The ChatGPT app installs it. |
| Claude in Chrome | Work on pages where you are signed in. Only bots that run on Claude. | Anthropic's [Claude extension](https://claude.ai/chrome), which is not the Claude app |
| Your apps | Calendar, mail, chat and more | [Executor](https://executor.sh), which is free and runs on your computer |
| From T3 Code | Whatever you added there under **Settings → Tools** | T3 Code |

**Your screen.** What a bot sees goes to Claude or ChatGPT, whichever it runs on, so think before you turn it on for a computer
with private or company data. On a Mac, turn on T3 Code under System Settings → Privacy & Security → **Accessibility** and
**Screen Recording**. With "Look only", Relay itself refuses every click, whatever the bot asks for. Bots never get your
clipboard this way.

**Codex computer use** is a second way to use Mac apps. Codex gives it to every bot on ChatGPT as soon as the ChatGPT app has
it, so here you can turn it off for your Relay bots. "Look only" does not count for it. Your screen is the better first choice:
it works for bots on Claude too, and also on Linux. In [T3 Code's own test](https://github.com/pingdotgg/t3code/pull/51076) Codex
computer use did four of six tasks every time, and failed when it had to click many times in a row. macOS asks for its
permissions separately, for "Codex Computer Use". The switch is a small file in your bots' folder, and Codex has to trust that
folder to read it, so Relay tells it to.

**Claude in Chrome.** macOS can keep Chrome's folder closed for Relay. Then Relay says "Not sure" instead of guessing, and **Try
it** asks a bot.

**Your apps.** Type `executor` in a terminal to add apps. Your bots never see your passwords. Now say "move my dentist to
four". The bot asks before it changes something, when the app is set to ask. That it waits for your "yes" is a rule for the
bot, not a lock.

Bots that run on Claude can also use the accounts you connected in Claude itself. You change those at claude.ai.

## More places to use it

**Another computer:** install Relay on the computer you use. It needs T3 Code there, and nothing else. Do your projects live
on a second computer? Link that one in T3 Code under **Settings → Environments → Linked environments**, and your bots work
there too. The link has its own access: choose **Full access** there as well if the bots should write to threads with full
access on that computer. To change it later, link the same computer again.

**Your phone:** press the bot's face, then **Use on phone**, and scan the code. The phone needs Tailscale, signed in as you,
and the computer with Relay must be awake.

**The Mac app:** on a Mac with Apple's free build tools (`xcode-select --install`), the installer also builds a small app from
one Swift file, `web/mac/Relay.swift`. Its pill floats above every app and has an icon in the menu bar. Control-Option-R calls
or hangs up from anywhere. With **Free**, press it once to talk and once more to send. It uses the Safari engine of macOS, so it is smaller than 1 MB. `relay app` builds it again.

**A Call button inside T3 Code:** under Settings → Tools, add an MCP server named `relay` with the address
`http://127.0.0.1:4820/mcp`. Then say "call Atlas about this" in any new thread. The bot already knows what the thread is
about. To keep the call inside T3 Code, use its desktop app and choose Settings → Browser → Open links in → **T3 Code**.

## The parts

| Part | Uses |
|---|---|
| `Relay.ts` | The core: bots and calls. It knows no vendor. |
| `Team.ts`, `T3.ts` | T3 Code, with one lasting thread for each bot |
| `Bots.ts` | Making, changing and deleting bots: who may, your yes, and undo |
| `BotTools.ts`, `BotDoor.ts` | The tools with which a bot asks for that, and the way from its thread to Relay |
| `Needs.ts` | The threads in T3 Code that wait for you |
| `Integrations.ts`, `ScreenGate.ts` | What else the bots can use, and the filter in front of the screen |
| `Apps.ts`, `CodexScreen.ts` | Which apps are on this computer, and the switch for Codex computer use |
| `Mornings.ts` | The morning brief |
| `Update.ts` | The look for a newer Relay, and the Update button |
| `Journal.ts` | The activity log |
| `Ears.ts` | Hex, speech to text |
| `Voice.ts` | Kokoro, text to speech |
| `Calls.ts` | Live calls, with one file for each way: `ChatGptVoice.ts` and `OpenAiVoice.ts` |
| `Plug.ts`, `Mcp.ts` | The Call button inside T3 Code, and the few words of MCP that Relay speaks |
| `Door.ts`, `Peer.ts` | Who may come in |
| `People.ts` | The first bot, and the rules every bot gets |

`src/main.ts` picks each part in a single line. To replace one, write another layer for its service and change that line.
Other apps can read every action at `/openapi.json`. Settings are in `src/Config.ts`.

The bots work in `~/Relay`, one project in T3 Code. Each bot has one thread of its own there. It stays in T3 Code's
**Snoozed** list and comes back only when it needs you, so your list shows just the threads you asked for.

To change Relay, clone this repository and run `./setup.sh`, then `pnpm start`. That needs Node 24 and pnpm. `pnpm check` checks the types. `pnpm test` runs the tests with stand-ins for Codex, OpenAI and T3 Code, so they need no account.

## Safety

- T3 Code enforces the [access](#access) you approved. With "Auto", it asks you in T3 Code about anything unusual. With "Full
  access", it does not ask.
- The rules tell bots to ask before they send, publish, merge, delete or buy. That is an instruction, not a lock.
- Relay listens on this computer only and refuses other users of it. Programs that you run yourself can reach it. Never use
  `tailscale funnel`.

## License

[MIT](LICENSE). Hex, Kokoro, Codex and T3 Code have their own licenses. `setup.sh` downloads Hex, and Relay downloads the
speech models. This repository contains none of them.
