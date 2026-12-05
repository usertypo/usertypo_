'use strict';

// Live presence over the chat hub socket (online / away / offline) and the
// pieces that stop polling Supabase while it is connected.

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { pathToFileURL } = require('url');
const test = require('node:test');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
const loadRules = () => import(pathToFileURL(path.join(root, 'workers', 'chat', 'src', 'rules.mjs')).href);

test('presence: any visible tab is online, all hidden is away, none is offline', async () => {
    const { aggregatePresence, cleanTabState, PRESENCE_GRACE_MS } = await loadRules();
    assert.equal(aggregatePresence([]), 'offline');
    assert.equal(aggregatePresence(['away']), 'away');
    assert.equal(aggregatePresence(['away', 'away']), 'away');
    assert.equal(aggregatePresence(['away', 'online']), 'online');
    assert.equal(cleanTabState('away'), 'away');
    assert.equal(cleanTabState('offline'), 'online', 'a tab can only say online or away');
    assert.equal(cleanTabState(undefined), 'online');
    assert.ok(PRESENCE_GRACE_MS >= 5000, 'grace covers a reload');
});

test('notifications worker binds each env to its own chat UserHub', () => {
    const toml = read('workers', 'notifications', 'wrangler.toml');
    assert.match(toml, /\[\[env\.dev\.durable_objects\.bindings\]\][^[]*script_name = "usertypo-chat-dev"/);
    assert.match(toml, /\[\[env\.production\.durable_objects\.bindings\]\][^[]*script_name = "usertypo-chat"\s/);
});

function makeChatEnv(t) {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const docListeners = {};
    const document = {
        visibilityState: 'visible',
        readyState: 'complete',
        addEventListener: (type, fn) => { (docListeners[type] = docListeners[type] || []).push(fn); },
        getElementById: () => null,
    };
    const sockets = [];
    class FakeWebSocket {
        constructor(url) {
            this.url = url;
            this.readyState = 0;
            this.sent = [];
            this.listeners = {};
            sockets.push(this);
        }
        addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
        send(data) { this.sent.push(data); }
        close() { this.readyState = 3; (this.listeners.close || []).forEach((fn) => fn()); }
        open() { this.readyState = 1; (this.listeners.open || []).forEach((fn) => fn()); }
        receive(obj) { (this.listeners.message || []).forEach((fn) => fn({ data: JSON.stringify(obj) })); }
        requests(e) { return this.sent.map((s) => { try { return JSON.parse(s); } catch (_) { return null; } }).filter((m) => m && m.e === e); }
    }
    let authListener = null;
    const window = {
        USERTYPO_CONFIG: { chat: { url: 'https://chat.example' } },
        usertypoAuth: {
            onChange: (fn) => { authListener = fn; },
            getState: () => ({ isSignedIn: true, user: { id: 'me' }, clerk: { session: { getToken: async () => 'tok' } } }),
        },
    };
    const context = vm.createContext({
        window, document, WebSocket: FakeWebSocket, console: { warn() {} },
        setTimeout, clearTimeout, setInterval, clearInterval, Promise, JSON, Math, Date, Object, String, Number,
        localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    });
    vm.runInContext(read('js', 'api', 'chat.js'), context);
    const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
    return {
        window, document, sockets, flush,
        chat: window.usertypoChat,
        signIn: () => authListener({ isSignedIn: true, user: { id: 'me' } }),
        setVisibility: (v) => { document.visibilityState = v; (docListeners.visibilitychange || []).forEach((fn) => fn()); },
    };
}

test('chat client: tab state on connect, snapshot, live updates and one message per tab switch', async (t) => {
    const env = makeChatEnv(t);
    const events = [];
    env.chat.on('presence', (e) => events.push(e));

    env.signIn();
    await env.flush();
    const ws = env.sockets[0];
    assert.match(ws.url, /\/user\/ws\?state=online$/);
    ws.open();

    // Before the hub answers, the server flag is the fallback.
    assert.equal(env.chat.presenceOf('friend_a', true), 'online');
    assert.equal(env.chat.presenceOf('friend_a', false), 'offline');

    ws.receive({ t: 'ev', e: 'hub.ready', p: { userId: 'me', unread: 0 } });
    assert.equal(env.chat.isLive(), true);
    const snap = ws.requests('presence.snapshot');
    assert.equal(snap.length, 1);
    ws.receive({ t: 'ack', id: snap[0].id, ok: true, presence: { friend_a: 'away', friend_b: 'online', friend_c: 'nonsense' } });
    await env.flush();

    assert.equal(env.chat.isPresenceLive(), true);
    assert.equal(env.chat.presenceOf('friend_a', true), 'away', 'live state beats the server flag');
    assert.equal(env.chat.presenceOf('friend_b', false), 'online');
    assert.equal(env.chat.presenceOf('friend_c', true), 'offline');
    assert.equal(env.chat.presenceOf('stranger', true), 'offline');
    assert.ok(events.some((e) => e.snapshot));

    ws.receive({ t: 'ev', e: 'presence.update', p: { userId: 'friend_c', state: 'online' } });
    assert.deepEqual({ ...events[events.length - 1] }, { userId: 'friend_c', state: 'online', prev: 'offline' });
    const count = events.length;
    ws.receive({ t: 'ev', e: 'presence.update', p: { userId: 'friend_c', state: 'online' } });
    assert.equal(events.length, count, 'no event when nothing changed');

    const setsBefore = ws.requests('presence.set').length;
    env.setVisibility('hidden');
    env.setVisibility('visible');
    const sets = ws.requests('presence.set').slice(setsBefore);
    assert.deepEqual(sets.map((m) => m.p.state), ['away', 'online']);

    // Socket drops: back to the server flag until the next snapshot.
    ws.close();
    assert.equal(env.chat.isLive(), false);
    assert.equal(env.chat.isPresenceLive(), false);
    assert.equal(env.chat.presenceOf('friend_a', true), 'online');
});

test('chat client: a background tab connects as away; friends.changed refreshes the snapshot', async (t) => {
    const env = makeChatEnv(t);
    env.document.visibilityState = 'hidden';
    env.signIn();
    await env.flush();
    const ws = env.sockets[0];
    assert.match(ws.url, /\?state=away$/);
    ws.open();
    ws.receive({ t: 'ev', e: 'hub.ready', p: { userId: 'me', unread: 0 } });
    assert.equal(ws.requests('presence.snapshot').length, 1);

    env.chat.friendsChanged('friend_x');
    assert.deepEqual(ws.requests('friends.changed').map((m) => m.p.peerId), ['friend_x']);
    ws.receive({ t: 'ev', e: 'friends.changed', p: { userId: 'friend_y' } });
    t.mock.timers.tick(1000);
    assert.equal(ws.requests('presence.snapshot').length, 2, 'one debounced snapshot for both changes');
});

test('presence heartbeat is skipped while the chat hub carries presence', async (t) => {
    t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
    const rpcs = [];
    let live = true;
    const document = { visibilityState: 'visible', readyState: 'complete', addEventListener() {} };
    const window = {
        USERTYPO_CONFIG: { supabase: { url: 'https://db.example', publishableKey: 'sb_publishable_test' } },
        addEventListener() {},
        usertypoChat: { isLive: () => live },
        usertypoAuth: {
            ready: async () => {},
            getState: () => ({ isSignedIn: true, user: { id: 'me' } }),
            onChange() {},
        },
        usertypoDb: {
            getClerkToken: async () => 'tok',
            getClient: async () => ({ rpc: async (name) => { rpcs.push(name); return { error: null }; } }),
        },
    };
    const context = vm.createContext({
        window, document, console: { warn() {} }, fetch: () => Promise.resolve({ ok: true }),
        setTimeout, setInterval, clearInterval, clearTimeout, Promise, JSON, Math, Date,
    });
    vm.runInContext(read('js', 'api', 'presence.js'), context);
    const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
    await flush();
    t.mock.timers.tick(60000);
    await flush();
    assert.equal(rpcs.filter((n) => n === 'heartbeat').length, 0, 'no Supabase heartbeats while live');

    live = false; // hub dropped
    t.mock.timers.tick(15000);
    await flush();
    assert.equal(rpcs.filter((n) => n === 'heartbeat').length, 1, 'heartbeat resumes as the fallback');
});

test('friend alerts: away friends are left out on arrival and announced when they come back', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const live = { friend_a: 'away', friend_b: 'online', friend_c: 'offline' };
    const handlers = [];
    const summaries = [];
    const toasts = [];
    const document = { readyState: 'complete', addEventListener() {} };
    const window = {
        addEventListener() {},
        usertypoChat: {
            isConfigured: () => true,
            isPresenceLive: () => true,
            presenceOf: (id) => live[id] || 'offline',
            on: (e, fn) => { if (e === 'presence') handlers.push(fn); return () => {}; },
        },
        usertypoFriends: {
            loadDashboard: async () => ({ friends: [
                { user_id: 'friend_a', username: 'Ann' },
                { user_id: 'friend_b', username: 'Bo' },
                { user_id: 'friend_c', username: 'Cy' },
            ] }),
        },
        usertypoNotifications: {
            emitFriendOnlineNotification: async (n) => { summaries.push(n.title); },
            addEphemeral: (n) => { toasts.push(n.title); },
        },
        usertypoAuth: {
            ready: async () => {},
            onChange: (fn) => fn({ isSignedIn: true, user: { id: 'me' } }),
        },
    };
    const context = vm.createContext({ window, document, console: { warn() {} }, setTimeout, clearTimeout, Promise, Date, Object });
    vm.runInContext(read('js', 'api', 'friend-online-notify.js'), context);
    const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
    const change = async (userId, state) => {
        const prev = live[userId];
        live[userId] = state;
        handlers.forEach((fn) => fn({ userId, state, prev }));
        await flush();
    };
    await flush();
    assert.deepEqual(summaries, ['Bo is online'], 'away Ann is not in the arrival summary');

    await change('friend_a', 'online');
    assert.deepEqual(toasts, ['Ann is online'], 'Ann is announced when she comes back to her tab');

    await change('friend_a', 'away');
    await change('friend_a', 'online');
    await change('friend_b', 'away');
    await change('friend_b', 'online');
    assert.equal(toasts.length, 1, 'away and back after being announced stays quiet');

    await change('friend_c', 'away');
    assert.equal(toasts.length, 1, 'arriving on a background tab is not announced yet');
    await change('friend_c', 'online');
    assert.deepEqual(toasts.slice(1), ['Cy is online']);

    t.mock.timers.tick(11 * 60 * 1000);
    await change('friend_a', 'offline');
    await change('friend_a', 'online');
    assert.deepEqual(toasts.slice(2), ['Ann is online'], 'a new online stretch after going offline is announced again');
});

test('notifications worker dev env keeps its vars on the env (not swallowed by the hub binding table)', () => {
    const toml = read('workers', 'notifications', 'wrangler.toml');
    const dev = toml.slice(toml.indexOf('[env.dev]'));
    const varsAt = dev.search(/^vars = \{/m);
    const firstTable = dev.search(/^\[\[env\.dev\./m);
    assert.ok(varsAt > 0, 'env.dev has vars');
    assert.ok(varsAt < firstTable, 'vars must come before the first [[env.dev.*]] table, or TOML attaches them to it');
    assert.match(dev.slice(0, firstTable), /SUPABASE_URL/);
});

function makeToastEnv(storage, focused) {
    const winListeners = {};
    const makeEl = () => {
        const el = {
            attrs: {}, children: [], dataset: {}, style: {}, className: '', textContent: '', innerHTML: '',
            classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
            setAttribute(k, v) { el.attrs[k] = String(v); },
            appendChild(c) { el.children.push(c); return c; },
            addEventListener() {},
            querySelector: () => null,
            querySelectorAll: () => [],
        };
        return el;
    };
    const stack = makeEl();
    stack.insertBefore = (c) => { stack.children.unshift(c); return c; };
    stack.querySelector = (sel) => {
        const m = /data-notification-id="([^"]*)"/.exec(sel);
        return (m && stack.children.find((c) => c.attrs['data-notification-id'] === m[1])) || null;
    };
    const state = { focused };
    const document = {
        visibilityState: 'visible',
        readyState: 'complete',
        hasFocus: () => state.focused,
        getElementById: (id) => (id === 'save-toast' ? stack : null),
        createElement: makeEl,
        addEventListener() {},
    };
    const window = {
        setInterval, clearInterval, setTimeout, clearTimeout,
        addEventListener: (type, fn) => { (winListeners[type] = winListeners[type] || []).push(fn); },
        dispatchEvent() {},
        usertypoAuth: { ready: () => new Promise(() => {}), getState: () => ({}), onChange() {} },
    };
    const localStorage = {
        getItem: (k) => (storage.has(k) ? storage.get(k) : null),
        setItem: (k, v) => storage.set(k, String(v)),
        removeItem: (k) => storage.delete(k),
    };
    const context = vm.createContext({
        window, document, localStorage, console: { warn() {}, error() {} },
        CustomEvent: function () {}, requestAnimationFrame: () => {},
        setTimeout, clearTimeout, setInterval, clearInterval, Promise, JSON, Math, Date, Object, String, Array, Number,
    });
    vm.runInContext(read('js', 'api', 'notifications.js'), context);
    return {
        api: window.usertypoNotifications,
        toasts: () => stack.children.filter((c) => c.attrs['data-notification-id']).map((c) => c.attrs['data-notification-id']),
        focus: () => { state.focused = true; (winListeners.focus || []).forEach((fn) => fn()); },
    };
}

test('notification toasts wait for the focused tab and show in only one tab', () => {
    const storage = new Map();
    const note = { id: 'n1', type: 'friend_accepted', title: 'Bo accepted your friend request' };

    const background = makeToastEnv(storage, false); // visible window, not focused
    background.api.showToast(note);
    assert.deepEqual([...background.toasts()], [], 'held while the window is not focused');

    const active = makeToastEnv(storage, true); // the window you're using
    active.api.showToast(note);
    assert.deepEqual([...active.toasts()], ['n1']);

    background.focus();
    assert.deepEqual([...background.toasts()], [], 'not repeated after it showed in another tab');

    const fresh = { id: 'n2', type: 'friend_accepted', title: 'Cy accepted your friend request' };
    background.api.showToast(fresh);
    assert.deepEqual([...background.toasts()], ['n2'], 'focused now, so it shows straight away');
});

test('a held toast shows once the tab gets focus', () => {
    const tab = makeToastEnv(new Map(), false);
    tab.api.showToast({ id: 'n3', type: 'friend_accepted', title: 'Ann accepted your friend request' });
    assert.deepEqual([...tab.toasts()], []);
    tab.focus();
    assert.deepEqual([...tab.toasts()], ['n3']);
});

test('notifications worker prod env keeps its vars on the env too', () => {
    const toml = read('workers', 'notifications', 'wrangler.toml');
    const prod = toml.slice(toml.indexOf('[env.production]'), toml.indexOf('[env.dev]'));
    const varsAt = prod.search(/^vars = \{/m);
    const firstTable = prod.search(/^\[\[env\.production\./m);
    assert.ok(varsAt > 0 && varsAt < firstTable, 'prod vars must come before the first [[env.production.*]] table');
    assert.match(prod.slice(0, firstTable), /skebosepedaxnvcaizka/);
});
