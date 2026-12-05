import { DurableObject } from 'cloudflare:workers';
import { getActiveAnnouncement, type Announcement, type Env } from './auth';
import { event, keepAlive } from './socket';

type Stored = { value: Announcement | null };

/**
 * One instance (`site`) that every open tab connects to, signed in or not, at /site/ws.
 * It pushes site-wide state so tabs don't poll Supabase for it:
 *
 * - `announcement`: sent on connect, then again whenever the admin worker publishes or
 *   removes one (`/internal/announcement`). Payload is {id, message} or null.
 *
 * Sockets hibernate; the client's 'ping' is answered by the runtime without waking it.
 */
export class SiteHub extends DurableObject<Env> {
  private loading: Promise<Stored | undefined> | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    keepAlive(ctx);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/internal/announcement' && request.method === 'POST') {
      const body = await request.json() as { announcement?: { id?: unknown; message?: unknown } | null };
      const a = body.announcement;
      const value = a && a.id ? { id: String(a.id), message: String(a.message || '') } : null;
      await this.ctx.storage.put('announcement', { value } satisfies Stored);
      for (const ws of this.ctx.getWebSockets()) event(ws, 'announcement', value);
      return Response.json({ ok: true, sockets: this.ctx.getWebSockets().length });
    }

    if (request.headers.get('Upgrade') !== 'websocket') {
      return Response.json({ ok: false, error: 'websocket_required' }, { status: 426 });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    const stored = await this.announcement();
    // Unknown (Supabase down on first load): say nothing; the tab checks for itself.
    if (stored) event(server, 'announcement', stored.value);
    return new Response(null, { status: 101, webSocket: client });
  }

  /** From storage; loaded from Supabase once, after that only the admin worker changes it. */
  private async announcement(): Promise<Stored | undefined> {
    const stored = await this.ctx.storage.get<Stored>('announcement');
    if (stored) return stored;
    if (!this.loading) {
      this.loading = (async () => {
        const value = await getActiveAnnouncement(this.env);
        if (value === undefined) return undefined;
        const fresh: Stored = { value };
        await this.ctx.storage.put('announcement', fresh);
        return fresh;
      })().finally(() => { this.loading = null; });
    }
    return this.loading;
  }

  async webSocketMessage(): Promise<void> {
    // Nothing to handle: tabs only listen ('ping' is auto-answered).
  }

  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try { ws.close(code, 'closing'); } catch { /* already closed */ }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    try { ws.close(1011, 'error'); } catch { /* already closed */ }
  }
}
