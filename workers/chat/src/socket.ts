// Small helpers shared by both Durable Objects.
// Wire format (same as multiplayer):
//   client → server  {t:'auth'|'req'|'emit', e, p, id}
//   server → client  {t:'ack', id, ok, ...} | {t:'ev', e, p}

export type Incoming = { t: string; e: string; p: Record<string, unknown>; id: string };

export function parseIncoming(message: string | ArrayBuffer): Incoming | null {
  if (typeof message !== 'string' || message.length > 4096) return null;
  try {
    const raw = JSON.parse(message) as Record<string, unknown>;
    const p = raw.p && typeof raw.p === 'object' ? raw.p as Record<string, unknown> : {};
    return { t: String(raw.t || ''), e: String(raw.e || ''), p, id: String(raw.id || '').slice(0, 64) };
  } catch {
    return null;
  }
}

export function sendJson(ws: WebSocket, obj: unknown): void {
  try {
    ws.send(JSON.stringify(obj));
  } catch { /* socket already closed */ }
}

export function ack(ws: WebSocket, id: string, payload: Record<string, unknown>): void {
  if (id) sendJson(ws, { t: 'ack', id, ...payload });
}

export function event(ws: WebSocket, e: string, p: unknown): void {
  sendJson(ws, { t: 'ev', e, p });
}

export function keepAlive(ctx: DurableObjectState): void {
  try {
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  } catch { /* older runtimes */ }
}
