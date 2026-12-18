# IM Connect

Bridge Feishu (Lark) and WeChat chats to DeepSeek Harness. The plugin opens a
Feishu long-connection (and optionally a WeChat iLink bot); every text message
in an allowed chat becomes one headless `dsh` turn, and the answer streams back
to the chat.

## What it does

- One persisted dsh session per chat (`chat_id` → `sessionId`), resumed with
  `--session-id` so follow-ups continue the same conversation.
- Streaming progress in a single card (`思考中` → `生成中` → `执行中` → `完成`).
- Per-chat FIFO queue: two messages in one chat never run concurrently.
- Optional chat/sender allow-lists, and message de-duplication.
- Agent tool `weixin_send`: any session can notify the bound WeChat user. The
  latest inbound `context_token` is persisted next to the auth file (0600), so
  sends survive a bridge restart; the token still expires after roughly a day
  without an inbound message. A rejected send surfaces the iLink error instead
  of reporting success.
- Agent tool `feishu_send`: any session can push a text message to a Feishu
  chat through the bot's REST API — independent of the long connection, so it
  works whenever the credentials are valid. A missing `chatId` targets the
  most recently active chat (the last chat that messaged the bot).
- Notification bell on any user message (the web chat's message action row):
  arming it pushes the turn's final answer to the most recently active Feishu
  chat once the session's agent goes idle — page may be closed. State is
  in-memory (a plugin reload clears pending bells); the notice needs at least
  one chat to have messaged the bot.

## How it runs

The plugin is a thin connector. It does not talk to the model directly; for
each message it spawns the harness's own headless profile
(`dsh --profile headless --json`), parses the NDJSON event stream, and renders
the result. That keeps behavior identical to the CLI and works on any host
profile that stays alive long enough to hold the connection (for example the
`web` or `desktop` profile, or the standalone `dsh-im-connect` binary).

## Configuration

Config lives in the `config:` block of `cordis.patch.yml`. Secrets are read
from environment variables by default:

| Env var | Meaning |
|---|---|
| `FEISHU_APP_ID` | Feishu app id (`cli_…`) |
| `FEISHU_APP_SECRET` | Feishu app secret |
| `FEISHU_ENCRYPT_KEY` | Event encryption key, if enabled |
| `FEISHU_VERIFICATION_TOKEN` | Event verification token, if enabled |
| `DSH_FEISHU_WORKSPACE` | Project directory the agent operates on |

Optional `dsh.patchFile` points at a provider overlay when the headless profile
should use a non-default provider. The model credential is **not** read by this
plugin: the bridge passes a bundled `headless-credentials.yml` that enables dsh's
credential store in headless, so the provider's `apiKeyEnv` resolves from
`~/.dsh/.credentials.yaml` (the Web Models page store). Store the key there once
under the name the provider patch declares; the bridge never handles it.

## Management panel

The bundle ships a web panel with a **left-sidebar entry** (the chat-bubble
icon, below the Schedule entry). It shows:

- **Bridge status** — active/inactive, plus the last reconnect error, if any.
- **App credentials** — `appId` (verbatim) and `appSecret` (fixed-length mask)
  through the same live form as the Plugins row page; values come from the
  Host across every config layer, an explicit edit action opens the inputs,
  and the secret value itself never leaves the Host. Edits apply live; the
  bridge reconnects within seconds.
- **Session mappings** — every `chat_id → sessionId` pair with its last-used
  time. Reset one chat (its next message opens a fresh session) or reset all;
  open a mapped session in the app when it belongs to the current workspace.

The panel reads and writes the mappings through the plugin's own authorized
HTTP API (`/im-connect/api`), which authenticates the GUI's browser
session exactly like the shipped `/api` routes. In compositions without a
web server (headless), the panel is absent and the bridge keeps working.

## Limits

- Text messages only.
- The host process must stay running; there is no built-in supervisor.
- Conversation history lives in dsh's own session store; clearing
  `sessionStore` starts fresh sessions.
- A session that is open in the desktop GUI is owned by the GUI's write
  handle: headless resumes of that session fail fast with
  `already owned by an active write handle` (surfaced verbatim in the Feishu
  error card). Archive the session in the sidebar to release it.
- When the bridge runs inside the desktop host, the spawned `dsh` child's
  environment is scrubbed of Node/Electron fork markers
  (`NODE_CHANNEL_FD`, `NODE_CHANNEL_SERIALIZATION_MODE`, `ELECTRON_RUN_AS_NODE`,
  `NODE_OPTIONS`) — inheriting them crashes Node's pre-execution before the
  CLI main runs.
