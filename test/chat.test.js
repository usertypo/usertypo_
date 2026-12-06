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

test('activity text: test labels, PB and chat notices', async () => {
    const { testLabel, pbText, chatText } = await loadRules();
    assert.equal(testLabel('time', 30), '30 seconds');
    assert.equal(testLabel('time', 1), '1 second');
    assert.equal(testLabel('words', 25), '25 words');
    assert.equal(testLabel('quote', 0), 'Quote');
    assert.equal(testLabel('zen', 5), 'Zen 5');
    assert.deepEqual(pbText('Sam', { mode: 'time', amount: 30, wpm: 86.99, accuracy: 97.6 }), {
        title: 'Sam set a new PB in a 30-sec test at 87 WPM!',
        body: '98% accuracy',
    });
    assert.equal(pbText('Sam', { mode: 'words', amount: 10, wpm: 50 }).title, 'Sam set a new PB in a 10-word test at 50 WPM!');
    assert.equal(pbText('Sam', { mode: 'time', amount: 60, wpm: 50 }).body, '');
    assert.equal(pbText('Sam', { mode: 'time', amount: 8, wpm: 50 }).title, 'Sam set a new PB in an 8-sec test at 50 WPM!');
    assert.equal(pbText('Sam', { mode: 'quote', amount: 0, wpm: 50 }).title, 'Sam set a new PB in a quote test at 50 WPM!');
    assert.deepEqual(chatText('Sam', '  hi\n\nthere '), { title: 'Sam posted in Community chat', body: 'hi there' });
    const long = chatText('Sam', 'x'.repeat(300)).body;
    assert.equal([...long].length, 120);
    assert.ok(long.endsWith('…'));
});

test('activity audience follows profile visibility for PBs only', async () => {
    const { activityAudience } = await loadRules();
    assert.deepEqual(activityAudience('chat', 'private'), { friends: true, followers: true });
    assert.deepEqual(activityAudience('pb', 'public'), { friends: true, followers: true });
    assert.deepEqual(activityAudience('pb', undefined), { friends: true, followers: true });
    assert.deepEqual(activityAudience('pb', 'friends'), { friends: true, followers: false });
    assert.deepEqual(activityAudience('pb', 'private'), { friends: false, followers: false });
});

test('pbThrottle: every PB counts, even back to back in one test, up to the hourly cap', async () => {
    const { pbThrottle, PB_PER_HOUR } = await loadRules();
    const t0 = 1_000_000_000;
    let r = pbThrottle([], 'time:30', t0);
    assert.equal(r.ok, true);
    assert.equal(pbThrottle(r.recent, 'time:30', t0 + 1000).ok, true);
    let recent = [];
    for (let i = 0; i < PB_PER_HOUR; i++) recent = pbThrottle(recent, 'k' + i, t0 + i).recent;
    assert.equal(pbThrottle(recent, 'other', t0 + 10).ok, false);
    assert.equal(pbThrottle(recent, 'other', t0 + 60 * 60_000 + 10).ok, true);
});

const loadProfanity = () => import(pathToFileURL(path.join(root, 'workers', 'chat', 'src', 'profanity.mjs')).href);

test('word filter masks English, Hindi and Telugu bad words, case-insensitive and disguised', async () => {
    const { maskProfanity, hasProfanity } = await loadProfanity();
    for (const bad of ['niGGa', 'N1GG@', 'f.u.c.k', 'FUUUCKING', 'motherfucker', 'sh!t', 'a$$', 'BehenChod',
        'chutiya', 'मादरचोद', 'गाँड', 'गांड', 'भोसड़ी', 'भोसडी', 'లంజ', 'dengey', 'n​igga']) {
        assert.equal(hasProfanity(bad), true, bad);
        assert.match(maskProfanity(bad), /^\*+$/, bad);
    }
    assert.equal(maskProfanity('you f.u.c.k off'), 'you ******* off');
    assert.equal(maskProfanity('tu chutiya hai'), 'tu ******* hai');
});

test('word filter leaves normal words alone', async () => {
    const { maskProfanity } = await loadProfanity();
    for (const ok of ['class', 'assassin', 'Scunthorpe', 'Gandhi', 'cocktail', 'peacock', 'raccoon', 'dengue',
        'assignment', 'passage', 'Dickens', 'Fukuoka', 'laudable', 'moddable', 'therapist', 'Hancock', 'cumulative',
        'pass the test', 'bassist', 'नमस्ते दोस्त', 'నమస్కారం']) {
        assert.equal(maskProfanity(ok), ok, ok);
    }
});

test('cleanBody masks filtered words; room chat uses the same filter', async () => {
    const { cleanBody } = await loadRules();
    assert.deepEqual(cleanBody('gg you NIGGA'), { ok: true, body: 'gg you *****' });
    const hub = read('workers', 'multiplayer', 'src', 'hub.ts');
    assert.match(hub, /import \{ maskProfanity \} from '\.\.\/\.\.\/chat\/src\/profanity\.mjs'/);
    assert.match(hub, /return maskProfanity\(text\)/);
});

test('emoji button and typing indicator in both chats; DM delete/flag and typing events on the server', () => {
    const index = read('index.html');
    const room = read('pages', 'room.html');
    assert.match(index, /<script src="js\/ui\/emoji-picker\.js\?v=\d+"><\/script>\s*<script src="js\/ui\/chat-box\.js/);
    assert.match(index, /id="chat-emoji-btn"/);
    assert.match(index, /id="chat-typing"/);
    assert.match(room, /id="room-chat-emoji-btn"/);
    assert.match(room, /id="room-chat-typing"/);
    const userHub = read('workers', 'chat', 'src', 'user-hub.ts');
    for (const e of ['dm.typing', 'dm.delete', 'dm.report']) assert.ok(userHub.includes(`case '${e}'`), e);
    const globalChat = read('workers', 'chat', 'src', 'global-chat.ts');
    assert.ok(globalChat.includes("case 'global.typing'"));
    assert.ok(globalChat.includes("'/internal/report'"));
    assert.ok(read('workers', 'multiplayer', 'src', 'hub.ts').includes("'race:chat-typing'"));
});
