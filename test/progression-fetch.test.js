'use strict';

// Guards against the get_my_progression request loop (about 1M calls in one day
// from one browser): repeated calls must share requests, and forced refreshes
// must be rate limited without ever returning stale data.

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const test = require('node:test');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'js', 'api', 'progression.js'), 'utf8');

function load(t) {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    let calls = 0;
    let level = 1;
    const client = {
        rpc: async (name) => {
            assert.equal(name, 'get_my_progression');
            calls += 1;
            return { data: { level: level, xp_into_level: 0 }, error: null };
        },
    };
    const window = {
        usertypoAuth: {
            ready: async () => {},
            getState: () => ({ isSignedIn: true, user: { id: 'user_test' } }),
        },
        usertypoDb: { getClient: async () => client },
        dispatchEvent: () => {},
    };
    const context = vm.createContext({
        window: window,
        CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } },
        setTimeout: setTimeout,
        Promise: Promise,
        Date: Date,
        console: { warn() {}, info() {}, error() {} },
    });
    vm.runInContext(source, context);
    return {
        api: window.usertypoProgression,
        calls: () => calls,
        setLevel: (n) => { level = n; },
    };
}

// Let pending promise callbacks run without advancing the fake clock.
const flush = () => new Promise((resolve) => setImmediate(resolve));

test('concurrent and cached calls share one request', async (t) => {
    const p = load(t);
    const [a, b] = await Promise.all([p.api.getMine(), p.api.getMine()]);
    assert.equal(p.calls(), 1);
    assert.equal(a, b);
    await p.api.getMine();
    assert.equal(p.calls(), 1);
});

test('a burst of forced refreshes makes at most one request per gap', async (t) => {
    const p = load(t);
    await p.api.getMine();
    const burst = [];
    for (let i = 0; i < 1000; i++) burst.push(p.api.getMine({ force: true }));
    await flush();
    assert.equal(p.calls(), 1, 'forced calls inside the gap wait instead of fetching');
    t.mock.timers.tick(5000);
    await Promise.all(burst);
    assert.equal(p.calls(), 2, '1000 forced calls became one request');
});

test('a forced refresh returns fresh data, not the cache', async (t) => {
    const p = load(t);
    const before = await p.api.getMine();
    assert.equal(before.level, 1);
    p.setLevel(7); // e.g. the account was just reset or XP changed on the server
    const pending = p.api.getMine({ force: true });
    await flush();
    t.mock.timers.tick(5000);
    const after = await pending;
    assert.equal(after.level, 7);
    assert.equal(p.calls(), 2);
});

test('a forced refresh after the gap fetches immediately', async (t) => {
    const p = load(t);
    await p.api.getMine();
    t.mock.timers.tick(6000);
    p.setLevel(3);
    const after = await p.api.getMine({ force: true });
    assert.equal(after.level, 3);
    assert.equal(p.calls(), 2);
});
