// Deleting a DM: used by the sender's UserHub (their own message) and by GlobalChat (an admin, from a flag).
import type { Env } from './auth';

export type DeletedDm = {
  id: number;
  from: string;
  to: string;
  body: string;
  at: number;
  /** The conversation's newest remaining message (chat list preview), or null if none is left. */
  last: { body: string; at: number } | null;
};

/**
 * Soft-deletes message `id` (only if `senderId` sent it, when given) and fixes both chat-list rows:
 * the preview moves to the newest remaining message, and the recipient's unread count drops by one
 * if they hadn't read it yet. Returns null when there was nothing to delete.
 */
export async function deleteDirectMessage(env: Env, id: number, senderId?: string): Promise<DeletedDm | null> {
  const db = env.CHAT_DB;
  const row = await (senderId
    ? db.prepare('UPDATE chat_dm SET deleted_at = ? WHERE id = ? AND sender_id = ? AND deleted_at IS NULL RETURNING id, conv_key, sender_id, recipient_id, body, created_at')
      .bind(Date.now(), id, senderId)
    : db.prepare('UPDATE chat_dm SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL RETURNING id, conv_key, sender_id, recipient_id, body, created_at')
      .bind(Date.now(), id)
  ).first<{ id: number; conv_key: string; sender_id: string; recipient_id: string; body: string; created_at: number }>();
  if (!row) return null;

  const from = String(row.sender_id);
  const to = String(row.recipient_id);
  const [lastRow, newer] = await db.batch([
    db.prepare('SELECT body, created_at FROM chat_dm WHERE conv_key = ? AND deleted_at IS NULL ORDER BY id DESC LIMIT 1').bind(row.conv_key),
    // Unread counts every message from the sender since the recipient last opened the chat, so the
    // deleted one was unread if the unread count is larger than the number of newer messages.
    db.prepare('SELECT COUNT(*) AS n FROM chat_dm WHERE conv_key = ? AND sender_id = ? AND id > ? AND deleted_at IS NULL').bind(row.conv_key, from, row.id),
  ]);
  const lastRaw = (lastRow.results?.[0] as { body?: string; created_at?: number } | undefined) || null;
  const last = lastRaw ? { body: String(lastRaw.body || '').slice(0, 140), at: Number(lastRaw.created_at) } : null;
  const newerCount = Number((newer.results?.[0] as { n?: number } | undefined)?.n || 0);

  await db.batch([
    db.prepare('UPDATE chat_conv SET last_body = ? WHERE (user_id = ? AND peer_id = ?) OR (user_id = ? AND peer_id = ?)')
      .bind(last ? last.body : '', from, to, to, from),
    db.prepare('UPDATE chat_conv SET unread = unread - 1 WHERE user_id = ? AND peer_id = ? AND unread > ?')
      .bind(to, from, newerCount),
  ]);
  return { id: Number(row.id), from, to, body: String(row.body), at: Number(row.created_at), last };
}

/** Tells both people's hubs (all their tabs) that the message is gone. */
export function announceDmDeleted(env: Env, deleted: DeletedDm, skipUserId?: string): Promise<unknown> {
  const sides: Array<[string, string]> = [[deleted.from, deleted.to], [deleted.to, deleted.from]];
  return Promise.allSettled(sides
    .filter(([userId]) => userId !== skipUserId)
    .map(([userId, peerId]) => env.USER_HUB.get(env.USER_HUB.idFromName(`user:${userId}`))
      .fetch('https://chat.internal/internal/dm-deleted', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, peerId, id: deleted.id, last: deleted.last }),
      })));
}
