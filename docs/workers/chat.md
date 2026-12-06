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
  Requests: `global.history {before}`, `global.send {body}`, `global.delete {id}` (admins; `{id, kind:'dm'}` deletes a flagged DM), `global.typing`.
  Events: `global.new`, `global.deleted`, `global.typing {userId, name}`.
- `wss://…/user/ws` — subprotocols `['usertypo-chat', <Clerk session token>]`; the gateway verifies the token and routes to `user:<id>`.
  Requests: `conv.list`, `dm.history {peerId, before}`, `dm.send {peerId, body}`, `dm.read {peerId}`, `dm.typing {peerId}`,
  `dm.delete {peerId, id}` (your own message; gone for both people), `dm.report {peerId, id, reason, note}` (a message sent to you).
  Events: `hub.ready`, `dm.new`, `dm.read`, `dm.typing {from}`, `dm.deleted {id, peerId, last, unread}`.

Rules (`src/rules.mjs`, unit-tested in `test/chat.test.js`): 1–500 characters, control/bidi characters stripped, 5 messages per 10 s per user.
Bad words in English, Hindi (Devanagari and Latin spelling) and Telugu (Telugu script and Latin spelling) are replaced with `*` when a
message is sent (`src/profanity.mjs`, also used by room chat). Matching is case-insensitive and sees through look-alike characters
(`N1GG@`), dots between letters (`f.u.c.k`), repeated letters and zero-width characters. Short or ambiguous words only match as whole
words, so words like "class", "Gandhi" and "dengue" are left alone. Messages stored before the filter existed are not changed.

Typing: clients ping at most every 3 s while typing; the other side shows "X is typing…" for 5 s after the last ping or until the
message arrives. DM pings go hub to hub (friends only); Community pings are broadcast to everyone viewing, at most one per person per 2.5 s. Banned users can't send. DMs need an existing friendship and no block. Admins (`ADMIN_PUBLIC_IDS`) can delete Community posts; deletions are written to `admin_audit_log`. Reports go through the admin worker's `POST /reports`.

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

## Admin channel

Admins (`ADMIN_PUBLIC_IDS`) see an **Admin** row above Community in the chat box. It rides on the Community socket and lists:

- **Flagged Community messages**: `global.report {id, reason, note}` (reason is Spam, Harassment, Hate speech, Inappropriate or Other; Other needs a note). Each flag is also written to `user_reports` so it still shows in the admin panel. Limit: 5 flags per user per 10 minutes.
- **Flagged DMs**: `dm.report` on the reporter's `UserHub` checks the message was sent to them, then posts it to `GlobalChat`
  `/internal/report`. The card shows the message, who sent it and who flagged it, with a Delete button (`global.delete {id, kind:'dm'}`).
  Also written to `user_reports`. Limit: 5 flags per user per 10 minutes.
- **Contact-form messages**: `js/ui/contact.js` POSTs a copy to `POST /contact` (allowed origins only, 3 per IP per 10 minutes) alongside the formsubmit.co email.

Entries are stored in the `GlobalChat` Durable Object's own SQLite storage (`admin_feed` table), not D1. Admin sockets get `admin.new` live; `admin.history {before}` pages back. Admins keep the Community socket open while signed in, so the header dot lights up for new entries.
