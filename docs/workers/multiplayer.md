# Multiplayer worker

Real-time multiplayer runs on a **Cloudflare Worker + Durable Object** (`usertypo-mp` / `usertypo-mp-dev`).

**Scaling:** lobby DO (`lobby`) for matchmaking + **one DO per duel/room** (`room:{roomId}`).

Frontend config: `js/config/public.js` → `multiplayer.url` + `transport: 'cf'`.

## Room chat

Custom rooms have one chat for everyone in the room (no DMs), in the lobby and stats views (hidden while racing).

- Events (race socket): `race:chat-history {roomId}`, `race:chat-send {roomId, body}` and `race:chat-typing {roomId}`; pushes `race:chat` and `race:chat-typing {roomId, userId, name}`.
- Rules: 1–500 characters (control/bidi characters stripped), 5 messages per 10 s per player, only players still in the room can send.
  Bad words are masked with the chat worker's filter (`workers/chat/src/profanity.mjs`). Typing pings go out at most once per player every 2.5 s.
- Storage: the room's race Durable Object keeps the last 100 messages under `chat:<roomId>`. Every `persist()` deletes chat for rooms that are gone or disposed, so the chat disappears when the room closes.
- Client: `js/ui/room-chat.js` (mounted by `js/pages/room-race.js`), markup in `pages/room.html`.

## Type Shooter matches

`src/shooter.ts` (rules) and the `shooter:*` handlers in `src/hub.ts`.

- Lobby (`/ws`): `shooter:host {goal}` (joins the oldest open match with that
  goal, else opens one), `shooter:list`, `shooter:join-listing {listingId}`,
  `shooter:cancel`, `shooter:invite {toUserId, goal}` (friends, online,
  signed in), `shooter:respond {inviteId, accept}`, `shooter:cancel-invite`.
  Events: `shooter:listings`, `shooter:incoming`, `shooter:declined`,
  `shooter:expired`, `shooter:ready {roomId, goal, opponent}`.
- Match (`/ws?room=ts_…`, one DO per match, set up by `/internal/init-shooter`):
  `shooter:join {roomId}` returns the whole field; when both joined,
  `shooter:start {startAt, serverNow}`. Each correct letter is an emit
  `shooter:key [roomId, shapeId, count]`; accepted letters are broadcast as
  `shooter:prog`, refused ones go back as `shooter:reject`, and a shut-out
  player's letter is broadcast as `shooter:clash`. Power-ups: every 12-22 s, while a
  player has a free slot, `shooter:cube {id, word, row, wx, t}` (ids from
  `CUBE_BASE`); letters on it come back as `shooter:cprog`, the grab as
  `shooter:power [player, type, cubeId]`. The emit `shooter:use [roomId]`
  answers `shooter:used [player, type, ms]`. Frozen players' keys are refused;
  2x coins adds bonus coins that don't count toward the goal. `shooter:end` on the goal,
  time-up (5 min), a leave or a disconnect past the grace period.
- Rematch (lobby): `shooter:rematch {withUserId, goal}` records the ask and
  sends the other `shooter:rematch-ask {fromUserId, name}`; when the other asks
  back, a new match starts at the first ask's goal (`shooter:ready` to both).
  `shooter:rematch-cancel {withUserId}` sends `shooter:rematch-off`; an ask
  expires after 60 s. Asks are kept in memory only.
- Rewards are claimed by each client through `claim_minigame_rewards`.

## Secrets

From `workers/multiplayer`:

```bash
npx wrangler secret put CLERK_SECRET_KEY --env dev
npx wrangler secret put SUPABASE_URL --env dev
npx wrangler secret put SUPABASE_ANON_KEY --env dev
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY --env dev
```

Use `--env production` for production.

## Deploy

```bash
npm run worker:multiplayer:deploy:dev
npm run worker:multiplayer:deploy:prod
```

Health: `https://usertypo-mp-dev.usertypo2026.workers.dev/health`  
WebSocket: `wss://usertypo-mp-dev.usertypo2026.workers.dev/ws`

Local: `npm run worker:multiplayer:dev` then set `MULTIPLAYER_SERVER_URL=http://127.0.0.1:8787` in `.env`.

## Files

| Path | Purpose |
|------|---------|
| `workers/multiplayer/` | CF Worker + `MultiplayerHub` Durable Object |
| `js/api/multiplayer-cf-transport.js` | WebSocket client shim |
| `js/api/multiplayer.js` | SPA multiplayer client |
