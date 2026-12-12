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

## Tug of Type matches

`src/tug.ts` (rules) and the shared match plumbing in `src/hub.ts`.

- Lobby: the same `shooter:*` events with `game: 'tug'` on `shooter:host`,
  `shooter:invite` and `shooter:rematch` (no goal). Listings, invites and
  `shooter:ready` carry `game`; a host only matches listings of its own game,
  and each page shows only its own game's listings. The client sends
  `shooter:ready {game:'tug'}` to `/minigames/tug-of-type`.
- Match (`/ws?room=tt_…`, `/internal/init-shooter` with a `TugRoom`):
  `shooter:join` returns `{words, idx, prog, pos, ...}` (400 words from the
  `english` list); `shooter:start` after both join. Each correct letter is an
  emit `tug:key [roomId, wordIndex, count]`. Broadcasts: `tug:prog [idx,
  player, count, xp0, xp1]`, and when a word is finished first `tug:pull [idx,
  player, pos, wins0, wins1, xp0, xp1, coins0, coins1]`. `pos` goes + toward
  player 0. Refused letters come back as `tug:reject [idx, prog, reason]`
  (`seq`, `stale`, and `early` for the new word in the 0.5 s after a pull,
  `TUG_NEXT_MS`). `shooter:end {game:'tug', winner, reason, coins, xp, wins,
  pos}` at |pos| = 6, after 3 minutes, on a leave or a disconnect.

## Type Bomb matches

`src/bomb.ts` (rules) and the shared match plumbing in `src/hub.ts`.

- Lobby: the same `shooter:*` events with `game: 'bomb'`. `shooter:ready
  {game:'bomb'}` goes to `/minigames/type-bomb`.
- Match (`/ws?room=tb_…`, a `BombRoom` with a pool of `english` words):
  after both join, `bomb:round [round, first, startIn, wins0, wins1]` to both.
  The word is never broadcast: `bomb:word [round, wordIdx, word, landIn]` goes
  only to the holder, when the bomb is thrown to them (an alarm at the
  round's first throw, then with each pass). `shooter:join` includes the word
  only for its holder.
- The holder emits `bomb:key [roomId, round, wordIdx, count]`. The server
  refuses keys from the other player, out of order, or before the bomb has
  landed (`bomb:reject [round, wordIdx, prog, reason]`: `stale`, `seq`,
  `early`). Letters are acknowledged to the holder only (`bomb:prog [round,
  wordIdx, count, xp]`). The last letter throws the bomb: `bomb:pass [round,
  nextWordIdx, from, landIn, coins0, coins1, xp0, xp1]` to both, then
  `bomb:word` to the new holder. A new word is dealt once both have typed the
  current one, longer as the round goes on (`bombLengths`).
- The fuse (5-45 s after the first throw, `fuseAt`) is never sent. Alarms
  `shooter-bomb-blink` (1 s before: `bomb:blink [round]`) and
  `shooter-bomb-fuse`. If the bomb is still in the air the fuse alarm waits
  for it to land. Nobody may hold the bomb more than 3 s (`BOMB_HOLD_MS`) after
  it lands: each throw schedules `shooter-bomb-hold` (with the throw's `pass`
  number, so a passed bomb's alarm does nothing) at landing + 3 s + 250 ms
  (`BOMB_HOLD_GRACE_MS`, for the last key's trip). Keys after that are refused
  (`held`). The clients blink a held bomb for its last second themselves. Then
  `bomb:boom [round, loser, wins0, wins1, coins0, coins1, xp0, xp1, cause]`
  (`cause` is `fuse` or `hold`), and the next round starts `BOMB_AFTER_BOOM_MS + BOMB_COUNT_MS`
  later with the other player first. `shooter:end {game:'bomb', winner,
  reason, coins, xp, letters, wins, round, loser}` when someone has won 2
  rounds, on a leave or a disconnect.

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
