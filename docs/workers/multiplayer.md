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
