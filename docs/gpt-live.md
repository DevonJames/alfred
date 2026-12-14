# GPT-Live experimental voice stack

**Status:** experimental opt-in. Does **not** replace the cascade (`pnpm voice`).  
**Voice:** a saved OpenAI prompt-to-voice (default Alfred description). Set `ALFRED_GPT_LIVE_VOICE` to a builtin name such as `ripple` to opt out. Recording-based clones still need OpenAI approval.

## Run

```bash
# desktop + GPT-Live worker (sets ALFRED_VOICE_STACK=live for token dispatch)
make alfred VOICE=live
# or:
make alfred-live

# voice worker only
pnpm voice:live
```

Cascade remains:

```bash
make alfred          # or pnpm voice
```

Do **not** run both workers at once.

## What it is

LiveKit Agents worker (`apps/voice-agent/src/main-live.ts`) using OpenAI **GPT-Live-1** via `@livekit/agents-plugin-openai` (`GPTLiveModel`). Full-duplex audio; backend Responses model (`gpt-5.6-luna` by default) runs tools/reasoning.

Same Alfred brain as cascade: persona files, memory retrieve/store, due reminders, daily briefing, weather, Elgato lights, `delegate_task` harnesses.

## Session lifecycle (important)

Cascade keeps one long-lived room (`LIVEKIT_ROOM`, default `alfred-dev`) with `alfred-agent` always joined.

GPT-Live is different:

1. Each Talk mint creates a **fresh room** (`{LIVEKIT_ROOM}-live-{suffix}`).
2. The client JWT includes `RoomAgentDispatch` for `alfred-live`, and desktop also calls the Agent Dispatch API.
3. The worker accepts the job, joins as `alfred-agent`, runs GPT-Live.
4. When the client leaves, LiveKit ends the job (no standard participants left). Shutdown hooks close the AgentSession + GPT-Live model so OpenAI sockets do not linger. Desktop Talk Stop also calls `POST /api/token/end` (iOS uses `POST /api/session/end`) to **delete** the ephemeral room so Cloud does not keep showing an active session.

Live transcripts (user + assistant) publish on the same data topics as cascade (`alfred.user`, `alfred.caption`) via fire-and-forget `publishData` — they do not sit on the audio path. GPT-Live `transcript_delta` / `UserInputTranscribed` feed the HUD in parallel with speech.

**Clients:** desktop `voice-client`, the iOS Talk tab, and AlfredBot (`pnpm alfredbot`) all consume those topics. They do not pick a stack themselves — they join whatever room `/api/session/token` mints when the Mac is running cascade or `VOICE=live`, and render captions the same way either way. AlfredBot also listens for `alfred.expression` from the `show_expression` tool.

That unique-room design matters because LiveKit **only applies token agent dispatch when the room is first created**. Reusing a fixed room would leave Talk connected with **no agent** after the first session.

`/api/session/status` reports `agentPresent: true` whenever LiveKit is configured and `ALFRED_VOICE_STACK=live` (there is no always-on participant to probe). Ensure `pnpm voice:live` is running before Talk.

## Env

| Variable | Default | Notes |
| --- | --- | --- |
| `OPENAI_API_KEY` | — | Needs GPT-Live alpha access |
| `LIVEKIT_URL` / `API_KEY` / `API_SECRET` | — | Same as cascade |
| `ALFRED_VOICE_STACK` | unset (= cascade) | Set `live` for client token dispatch |
| `LIVEKIT_AGENT_NAME` | `alfred-live` | Explicit Agents dispatch name |
| `ALFRED_GPT_LIVE_VOICE` | unset | Builtin name (`ripple`, `marin`, …). Unset uses prompt-to-voice |
| `ALFRED_GPT_LIVE_VOICE_ID` | unset | Saved `voice_…` id. Skips creation |
| `ALFRED_GPT_LIVE_VOICE_PROMPT` | built-in Alfred description | Text description for `/v1/audio/voices` (`type: prompt`) |
| `ALFRED_GPT_LIVE_VOICE_NAME` | `Alfred` | Name stored on the saved voice |
| `ALFRED_GPT_LIVE_VOICE_CACHE` | `data/gpt-live/voice.json` | Reuses one voice id so sessions do not create a new voice each time |
| `ALFRED_GPT_LIVE_BACKEND_MODEL` | `gpt-5.6-luna` | Responses backend |
| `TYPESAFE_API_KEY` | — | Jev. Decides when a turn is a deep-research request |
| `ALFRED_JEV_MODEL` | `jev-latest` | System One model id |
| `ALFRED_RESEARCH_MODEL` | `gpt-5.6-terra` | Reasoning model that searches the web |
| `ALFRED_RESEARCH_EFFORT` | `high` | Reasoning effort for that research call |

When Jev marks a turn as research, Alfred acknowledges and keeps talking. The research runs in the background. When it finishes, Alfred adds one line to the end of the reply already in progress: that the results are ready, and asking whether to share them. A later yes shares the findings. Without `TYPESAFE_API_KEY`, research is not started.

Prompt-to-voice is free to create and billed as a normal GPT-Live session when spoken. The description is also appended to the session instructions, which OpenAI recommends for voice performance. Changing the prompt creates a new saved voice (100 per organization).

Memory / persona / briefing env vars are shared with cascade.

## Refs

- https://docs.typesafe.ai/primitives/choice
- https://developers.openai.com/api/docs/guides/custom-voices
- https://docs.livekit.io/agents/models/realtime/plugins/gpt-live/
- https://docs.livekit.io/agents/server/agent-dispatch/
- Weekend robot affect: [expressive-mode-robot.md](./expressive-mode-robot.md)
