'use strict';

const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const test = require('node:test');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
const loadRules = () => import(pathToFileURL(path.join(root, 'workers', 'chat', 'src', 'rules.mjs')).href);

test('cleanBody trims, strips control/bidi characters and enforces length', async () => {
    const { cleanBody, MAX_BODY_CHARS } = await loadRules();
    assert.deepEqual(cleanBody('  hi  '), { ok: true, body: 'hi' });
    assert.deepEqual(cleanBody('a\u0000b‮c'), { ok: true, body: 'abc' });
    assert.deepEqual(cleanBody('a\r\n\n\n\nb'), { ok: true, body: 'a\n\nb' });
    assert.deepEqual(cleanBody('   '), { ok: false, error: 'empty' });
    assert.deepEqual(cleanBody(42), { ok: false, error: 'empty' });
    assert.equal(cleanBody('x'.repeat(MAX_BODY_CHARS)).ok, true);
    assert.deepEqual(cleanBody('x'.repeat(MAX_BODY_CHARS + 1)), { ok: false, error: 'too_long' });
    // Emoji count as one character each.
    assert.equal(cleanBody('😀'.repeat(MAX_BODY_CHARS)).ok, true);
});

test('convKey is order-independent', async () => {
    const { convKey } = await loadRules();
    assert.equal(convKey('user_b', 'user_a'), 'user_a|user_b');
    assert.equal(convKey('user_a', 'user_b'), 'user_a|user_b');
});

test('rate limiter allows 5 per 10s window per user', async () => {
    const { createRateLimiter } = await loadRules();
    const rl = createRateLimiter();
    for (let i = 0; i < 5; i++) assert.equal(rl.hit('u1', 1000 + i), true);
    assert.equal(rl.hit('u1', 1010), false);
    assert.equal(rl.hit('u2', 1010), true);
    assert.equal(rl.hit('u1', 11_001), true);
});

test('parseCursor only accepts positive integers', async () => {
    const { parseCursor } = await loadRules();
    assert.equal(parseCursor('12'), 12);
    assert.equal(parseCursor(-3), 0);
    assert.equal(parseCursor('abc'), 0);
    assert.equal(parseCursor(undefined), 0);
});

test('chat worker declares both Durable Objects and the D1 binding in every env', () => {
    const toml = read('workers', 'chat', 'wrangler.toml');
    assert.equal((toml.match(/new_sqlite_classes = \["UserHub", "GlobalChat"\]/g) || []).length, 3);
    assert.equal((toml.match(/binding = "CHAT_DB"/g) || []).length, 3);
});

test('public config has chat URLs for prod and staging', () => {
    const src = read('js', 'config', 'public.js');
    assert.match(src, /usertypo-chat\.usertypo2026\.workers\.dev/);
    assert.match(src, /usertypo-chat-dev\.usertypo2026\.workers\.dev/);
});

test('header has the chat button and the friends page bubble is gone', () => {
    const html = read('index.html');
    assert.match(html, /id="header-chat-btn"/);
    assert.match(html, /id="chat-modal"/);
    assert.match(html, /js\/api\/chat\.js/);
    assert.match(html, /js\/ui\/chat-box\.js/);
    const friends = read('pages', 'friends.html');
    assert.doesNotMatch(friends, /friends-chat-toggle-btn/);
    assert.match(friends, /friend-chat-btn/);
    assert.match(friends, /usertypoChat\.open\(\{ peerId: friend\.user_id \}\)/);
});

test('room chat: real box replaces the placeholder, server handles race:chat events', () => {
    const room = read('pages', 'room.html');
    assert.match(room, /id="room-chat-container"/);
    assert.doesNotMatch(room, /lobby-chat-toggle-btn|Chat coming soon/);
    // Shown in lobby + stats, hidden while racing.
    assert.match(room, /body:has\(#test-view:not\(\.hidden\) #room-text-container\) #room-chat-container/);
    const hub = read('workers', 'multiplayer', 'src', 'hub.ts');
    assert.match(hub, /event === 'race:chat-send'/);
    assert.match(hub, /dropClosedRoomChats/);
    const router = read('js', 'router.js');
    assert.match(router, /js\/ui\/room-chat\.js/);
});
