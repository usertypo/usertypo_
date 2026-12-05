'use strict';

// The site announcement is pushed over the chat worker's SiteHub socket (/site/ws)
// instead of every tab polling Supabase once a minute.

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const test = require('node:test');
const assert = require('node:assert/strict');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

function classList() {
  const set = new Set(['hidden']);
  return {
    toggle(name, on) { if (on) set.add(name); else set.delete(name); },
    contains(name) { return set.has(name); },
  };
}

function load({ chatUrl, rpcRows = [] }) {
  const elements = {
    'site-announcement': { classList: classList(), style: {}, setAttribute() {} },
    'site-announcement-text': { textContent: '', appendChild(n) { this.textContent += n.textContent || ''; } },
    'site-announcement-close': { addEventListener() {} },
  };
  const sockets = [];
  const timers = [];
  let rpcCalls = 0;
  class FakeSocket {
    constructor(url) { this.url = url; this.readyState = 0; this.listeners = {}; sockets.push(this); }
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
    send() {}
    fire(type, ev) { (this.listeners[type] || []).forEach((fn) => fn(ev || {})); }
  }
  const window = {
    USERTYPO_CONFIG: { chat: chatUrl ? { url: chatUrl } : {}, features: {} },
    usertypoDb: {
      getClient: async () => ({ rpc: async () => { rpcCalls += 1; return { data: rpcRows, error: null }; } }),
    },
    addEventListener() {},
  };
  const context = {
    window,
    document: {
      readyState: 'complete',
      getElementById: (id) => elements[id] || null,
      querySelector: () => null,
      createTextNode: (t) => ({ textContent: t }),
      createElement: () => ({ addEventListener() {}, appendChild() {} }),
      addEventListener() {},
      visibilityState: 'visible',
    },
    localStorage: { getItem: () => '', setItem() {} },
    location: { hostname: 'usertypo.com' },
    WebSocket: FakeSocket,
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout() {},
    setInterval: (fn, ms) => { timers.push({ fn, ms, interval: true }); return timers.length; },
    clearInterval() {},
    console: { warn() {} },
    URL,
  };
  vm.runInNewContext(read('js/ui/announcement.js'), context);
  return { elements, sockets, timers, rpcCount: () => rpcCalls };
}

const box = (env) => env.elements['site-announcement'];
const flush = () => new Promise((r) => setImmediate(r));

test('announcement arrives over /site/ws and Supabase is not asked', async () => {
  const env = load({ chatUrl: 'https://chat.example' });
  assert.equal(env.sockets.length, 1);
  assert.equal(env.sockets[0].url, 'wss://chat.example/site/ws');
  env.sockets[0].fire('message', { data: JSON.stringify({ t: 'ev', e: 'announcement', p: { id: '7', message: 'Hello all' } }) });
  assert.equal(box(env).classList.contains('hidden'), false);
  assert.equal(env.elements['site-announcement-text'].textContent, 'Hello all');
  // A removal push hides it again.
  env.sockets[0].fire('message', { data: JSON.stringify({ t: 'ev', e: 'announcement', p: null }) });
  assert.equal(box(env).classList.contains('hidden'), true);
  // The fallback timer finds the push already arrived.
  env.timers.filter((t) => !t.interval).forEach((t) => t.fn());
  await flush();
  assert.equal(env.rpcCount(), 0);
});

test('no repeating Supabase poll; the only interval is the socket ping', () => {
  const env = load({ chatUrl: 'https://chat.example' });
  env.sockets[0].fire('open');
  const intervals = env.timers.filter((t) => t.interval);
  assert.equal(intervals.length, 1);
  assert.ok(intervals[0].ms >= 30000, 'ping interval');
  assert.doesNotMatch(read('js/ui/announcement.js'), /POLL_MS/);
});

test('falls back to one Supabase check when the socket never delivers', async () => {
  const env = load({ chatUrl: 'https://chat.example', rpcRows: [{ id: 3, message: 'From db' }] });
  env.timers.filter((t) => !t.interval).forEach((t) => t.fn());
  await flush(); await flush();
  assert.equal(env.rpcCount(), 1);
  assert.equal(box(env).classList.contains('hidden'), false);
});

test('without the chat worker it checks Supabase once on load', async () => {
  const env = load({ chatUrl: '' });
  await flush(); await flush();
  assert.equal(env.sockets.length, 0);
  assert.equal(env.rpcCount(), 1);
});

test('chat worker declares SiteHub (binding + migration) in every env', () => {
  const toml = read('workers/chat/wrangler.toml');
  assert.equal((toml.match(/\{ name = "SITE_HUB", class_name = "SiteHub" \}/g) || []).length, 3);
  assert.equal((toml.match(/tag = "v2"\r?\nnew_sqlite_classes = \["SiteHub"\]/g) || []).length, 3);
  assert.match(read('workers/chat/src/index.ts'), /export \{[^}]*SiteHub/);
});

test('admin worker binds SiteHub from the right chat script, vars before tables', () => {
  const toml = read('workers/admin/wrangler.toml');
  for (const [env, script] of [['production', 'usertypo-chat'], ['dev', 'usertypo-chat-dev']]) {
    const start = toml.indexOf(`[env.${env}]`);
    const next = toml.indexOf('\n[env.', start + 1);
    const block = toml.slice(start, next === -1 ? undefined : next);
    assert.match(block, new RegExp(`\\[\\[env\\.${env}\\.durable_objects\\.bindings\\]\\]\\r?\\nname = "SITE_HUB"\\r?\\nclass_name = "SiteHub"\\r?\\nscript_name = "${script}"`));
    assert.ok(block.indexOf('vars = {') < block.indexOf('[['), `${env}: vars must come before any table`);
  }
});
