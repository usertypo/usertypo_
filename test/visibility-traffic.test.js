'use strict';

// Dwell: one report per visit segment instead of a 30s heartbeat.
// Presence: heartbeats every 15s only while the tab is visible.

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const test = require('node:test');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');

function makeEnv(t, { enableTimers = true } = {}) {
    if (enableTimers) t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
    const listeners = { document: {}, window: {} };
    const on = (bag) => (type, fn) => { (bag[type] = bag[type] || []).push(fn); };
    const fire = (bag, type) => (bag[type] || []).forEach((fn) => fn());
    const document = {
        visibilityState: 'visible',
        readyState: 'complete',
        addEventListener: on(listeners.document),
    };
    const fetches = [];
    const rpcs = [];
    let uuid = 0;
    const authListeners = [];
    const window = {
        USERTYPO_CONFIG: {
            admin: { url: 'https://admin.example' },
            supabase: { url: 'https://db.example', publishableKey: 'sb_publishable_test' },
        },
        crypto: { randomUUID: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, '0')}` },
        addEventListener: on(listeners.window),
        usertypoAuth: {
            ready: async () => {},
            getState: () => ({ isSignedIn: true, user: { id: 'user_test' } }),
            onChange: (fn) => authListeners.push(fn),
        },
        usertypoDb: {
            getClerkToken: async () => 'token',
            getClient: async () => ({ rpc: async (name) => { rpcs.push(name); return { error: null }; } }),
        },
    };
    const context = vm.createContext({
        window, document, console: { warn() {}, info() {}, error() {} },
        fetch: (url, init) => { fetches.push({ url, body: JSON.parse(init.body || '{}') }); return Promise.resolve({ ok: true }); },
        setTimeout, setInterval, clearInterval, clearTimeout, Date, Promise, JSON, Math,
    });
    const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
    return {
        context, window, document, fetches, rpcs, flush,
        load: (file) => vm.runInContext(read('js', 'api', file), context),
        hide: () => { document.visibilityState = 'hidden'; fire(listeners.document, 'visibilitychange'); },
        show: () => { document.visibilityState = 'visible'; fire(listeners.document, 'visibilitychange'); },
        pagehide: () => fire(listeners.window, 'pagehide'),
    };
}

const visitReports = (env) => env.fetches.filter((f) => f.url === 'https://admin.example/presence/visit');

test('dwell sends nothing while the tab stays visible, then one report on hide', async (t) => {
    const env = makeEnv(t);
    env.load('dwell.js');
    await env.flush();
    t.mock.timers.tick(10 * 60 * 1000); // ten visible minutes
    await env.flush();
    assert.equal(env.fetches.length, 0, 'no heartbeat requests while visible');
    env.hide();
    await env.flush();
    const reports = visitReports(env);
    assert.equal(reports.length, 1);
    assert.equal(reports[0].body.duration_seconds, 600);
    env.pagehide(); // closing the hidden tab must not send a duplicate
    await env.flush();
    assert.equal(visitReports(env).length, 1);
});

test('dwell continues the same visit within 3 minutes and starts a new one after', async (t) => {
    const env = makeEnv(t);
    env.load('dwell.js');
    await env.flush();
    t.mock.timers.tick(60 * 1000);
    env.hide();
    t.mock.timers.tick(2 * 60 * 1000); // back within 3 minutes
    env.show();
    t.mock.timers.tick(30 * 1000);
    env.hide();
    await env.flush();
    let reports = visitReports(env);
    assert.equal(reports.length, 2);
    assert.equal(reports[1].body.visit_id, reports[0].body.visit_id, 'same visit');
    assert.equal(reports[1].body.duration_seconds, 90, 'hidden time is not counted');

    t.mock.timers.tick(4 * 60 * 1000); // away longer than 3 minutes
    env.show();
    t.mock.timers.tick(20 * 1000);
    env.hide();
    await env.flush();
    reports = visitReports(env);
    assert.equal(reports.length, 3);
    assert.notEqual(reports[2].body.visit_id, reports[0].body.visit_id, 'new visit');
    assert.equal(reports[2].body.duration_seconds, 20);
});

test('dwell continues the same visit across a reload within 3 minutes', async (t) => {
    const env = makeEnv(t);
    const storage = new Map();
    env.window.sessionStorage = {
        getItem: (k) => (storage.has(k) ? storage.get(k) : null),
        setItem: (k, v) => storage.set(k, String(v)),
        removeItem: (k) => storage.delete(k),
    };
    env.load('dwell.js');
    await env.flush();
    t.mock.timers.tick(40 * 1000);
    env.pagehide(); // reload: the old page goes away
    await env.flush();

    // The reloaded page: same tab storage, fresh script.
    const env2 = makeEnv(t, { enableTimers: false });
    env2.window.sessionStorage = env.window.sessionStorage;
    t.mock.timers.tick(5 * 1000);
    env2.load('dwell.js');
    await env2.flush();
    t.mock.timers.tick(20 * 1000);
    env2.hide();
    await env2.flush();

    const first = visitReports(env)[0].body;
    const second = visitReports(env2)[0].body;
    assert.equal(second.visit_id, first.visit_id, 'reload continues the visit');
    assert.equal(second.duration_seconds, 60, '40s before the reload + 20s after');
});

test('presence beats every 15s while visible and sends nothing from a background tab', async (t) => {
    const env = makeEnv(t);
    env.load('presence.js');
    await env.flush();
    const beats = () => env.rpcs.filter((n) => n === 'heartbeat').length;
    const afterStart = beats();
    assert.ok(afterStart >= 1, 'beats right away when visible');

    t.mock.timers.tick(15000);
    await env.flush();
    assert.equal(beats(), afterStart + 1, 'still every 15s');

    env.hide();
    await env.flush();
    const atHide = beats();
    t.mock.timers.tick(10 * 60 * 1000); // ten minutes in another tab
    await env.flush();
    assert.equal(beats(), atHide, 'no heartbeats while hidden');

    env.show();
    await env.flush();
    assert.equal(beats(), atHide + 1, 'beats immediately on return');
    t.mock.timers.tick(15000);
    await env.flush();
    assert.equal(beats(), atHide + 2);
});
