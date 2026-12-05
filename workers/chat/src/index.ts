import { verifyUserToken, type Env } from './auth';
import { GlobalChat } from './global-chat';
import { SiteHub } from './site-hub';
import { UserHub } from './user-hub';

export { GlobalChat, SiteHub, UserHub };

const PROTOCOL = 'usertypo-chat';

function originAllowed(env: Env, request: Request): boolean {
  const origin = request.headers.get('Origin');
  if (!origin) return true;
  const allowed = String(env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
  return allowed.includes(origin);
}

/**
 * Browsers can't set headers on WebSockets, so the Clerk token travels as the
 * second subprotocol: new WebSocket(url, ['usertypo-chat', token]).
 */
function tokenFromProtocols(request: Request): string {
  const parts = String(request.headers.get('Sec-WebSocket-Protocol') || '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
  if (parts[0] !== PROTOCOL) return '';
  return parts[1] || '';
}

function corsHeaders(request: Request): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': request.headers.get('Origin') || '',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

async function handleContact(request: Request, env: Env): Promise<Response> {
  // Browsers only: require an allowed Origin.
  if (!request.headers.get('Origin') || !originAllowed(env, request)) {
    return Response.json({ ok: false, error: 'origin_not_allowed' }, { status: 403 });
  }
  const cors = corsHeaders(request);
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (request.method !== 'POST') return Response.json({ ok: false, error: 'method_not_allowed' }, { status: 405, headers: cors });
  const text = await request.text();
  if (text.length > 8000) return Response.json({ ok: false, error: 'too_large' }, { status: 413, headers: cors });
  const stub = env.GLOBAL_CHAT.get(env.GLOBAL_CHAT.idFromName('global'));
  const res = await stub.fetch('https://chat.internal/internal/contact', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Chat-Client-Ip': request.headers.get('CF-Connecting-IP') || '' },
    body: text,
  });
  return new Response(res.body, { status: res.status, headers: { 'Content-Type': 'application/json', ...cors } });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/health') {
      return Response.json({ ok: true, service: 'usertypo-chat-gateway' });
    }
    // DO-to-DO endpoints are reached through stubs only.
    if (url.pathname.startsWith('/internal/')) {
      return Response.json({ ok: false, error: 'not_found' }, { status: 404 });
    }
    // Contact-form copy for the Admin channel (the email still goes out from the browser).
    if (url.pathname === '/contact') return handleContact(request, env);

    if (request.headers.get('Upgrade') !== 'websocket') {
      return Response.json({ ok: false, error: 'websocket_required' }, { status: 426 });
    }
    if (!originAllowed(env, request)) {
      return Response.json({ ok: false, error: 'origin_not_allowed' }, { status: 403 });
    }

    // Community chat: guests welcome (read-only); sign-in happens over the socket.
    if (url.pathname === '/global/ws') {
      const stub = env.GLOBAL_CHAT.get(env.GLOBAL_CHAT.idFromName('global'));
      return stub.fetch(request);
    }

    // Site-wide pushes (announcement) for every tab, signed in or not.
    if (url.pathname === '/site/ws') {
      const stub = env.SITE_HUB.get(env.SITE_HUB.idFromName('site'));
      return stub.fetch(request);
    }

    // Personal hub: verify first, then route to user:<id>.
    if (url.pathname === '/user/ws') {
      let userId = '';
      try {
        userId = await verifyUserToken(env, tokenFromProtocols(request));
      } catch {
        return Response.json({ ok: false, error: 'unauthorized' }, { status: 401 });
      }
      const headers = new Headers(request.headers);
      headers.set('X-Chat-User-Id', userId);
      headers.delete('Sec-WebSocket-Protocol');
      const stub = env.USER_HUB.get(env.USER_HUB.idFromName(`user:${userId}`));
      return stub.fetch(new Request(request.url, { method: 'GET', headers }));
    }

    return Response.json({ ok: false, error: 'not_found' }, { status: 404 });
  },
};
