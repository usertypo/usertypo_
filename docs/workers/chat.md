# Chat worker

Community chat and friend DMs run on **Worker `usertypo-chat` (`usertypo-chat-dev`) + two Durable Objects + D1**.

| Piece | What it does |
|-------|--------------|
| `GlobalChat` DO (`global`) | Holds every Community viewer's socket (guests read-only), writes posts to D1, broadcasts them, prunes posts older than 365 days (daily alarm). |
| `UserHub` DO (`user:<clerkId>`) | One per signed-in user. Holds that user's sockets, sends DMs (friend + block check, rate limit), writes to D1 and pushes to the recipient's hub. |
| D1 `usertypo-chat[-dev]` | `chat_global`, `chat_dm` (one row per DM, kept forever), `chat_conv` (chat list + unread per user). Schema: `workers/chat/schema.sql`. |
| Postgres | Read only: `profiles` (username, avatar, `is_banned`, `public_id`), `friendships`, `_block_exists`. |

`UserHub` is meant to become the single per-user socket: friend online/offline, friend requests and notifications can be added as new events there instead of polling.

Frontend: `js/api/chat.js` (`window.usertypoChat`) and `js/ui/chat-box.js` (`window.usertypoChatBox`, markup `#chat-modal` in `index.html`). Config: `js/config/public.js` → `chat.url` and `features.chat`.

## Protocol

- `wss://…/global/ws` — anyone. Server sends `global.init` (latest 50). Optional `{t:'auth', p:{token}}` to post.
  Requests: `global.history {before}`, `global.send {body}`, `global.delete {id}` (admins). Events: `global.new`, `global.deleted`.
- `wss://…/user/ws` — subprotocols `['usertypo-chat', <Clerk session token>]`; the gateway verifies the token and routes to `user:<id>`.
  Requests: `conv.list`, `dm.history {peerId, before}`, `dm.send {peerId, body}`, `dm.read {peerId}`. Events: `hub.ready`, `dm.new`, `dm.read`.

Rules (`src/rules.mjs`, unit-tested in `test/chat.test.js`): 1–500 characters, control/bidi characters stripped, 5 messages per 10 s per user. Banned users can't send. DMs need an existing friendship and no block. Admins (`ADMIN_PUBLIC_IDS`) can delete Community posts; deletions are written to `admin_audit_log`. Reports go through the admin worker's `POST /reports`.

## Setup

From `workers/chat`:

```bash
npx wrangler d1 create usertypo-chat-dev        # put the id in wrangler.toml ([[d1_databases]] and [[env.dev.d1_databases]])
npx wrangler d1 create usertypo-chat            # production id in [[env.production.d1_databases]]
npm run d1:migrate:dev
npx wrangler secret put CLERK_SECRET_KEY --env dev
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY --env dev
```

Use `--env production` / `d1:migrate:prod` for production, then set `features.chat: true` in `js/config/public.js`.

## Local

```bash
npm run worker:chat:d1:local
npm run worker:chat:dev                         # http://localhost:8787, needs .dev.vars with CLERK_SECRET_KEY + SUPABASE_SERVICE_ROLE_KEY
CHAT_WORKER_URL=http://localhost:8787 npm run dev
```

## Deploy

```bash
npm run worker:chat:deploy:dev
npm run worker:chat:deploy:prod
```

Health: `https://usertypo-chat-dev.usertypo2026.workers.dev/health`

## Free plan budget

D1 Free: 100k rows written/day (a DM is about 3 rows, a Community post 1). Durable Object sockets hibernate, so idle connections cost no duration. The tighter limit is 100k Worker requests/day across all workers; notification polling uses most of it today.
