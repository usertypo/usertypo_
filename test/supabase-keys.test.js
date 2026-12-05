// Supabase is retiring the legacy anon / service_role JWT keys. Workers must send the
// service key in BOTH apikey and Authorization (required for sb_secret keys), and no
// config may ship a legacy anon JWT.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const workers = ['admin', 'chat', 'leaderboards', 'multiplayer', 'notifications', 'site-stats'];
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('service calls never pair the anon key with a service Bearer', () => {
  const files = ['admin/src/auth.ts', 'admin/src/index.ts', 'multiplayer/src/auth.ts', 'leaderboards/src/index.ts', 'chat/src/auth.ts'];
  for (const f of files) {
    const src = read(`workers/${f}`);
    assert.doesNotMatch(src, /SUPABASE_ANON_KEY\s*\|\|\s*key/, f);
    assert.doesNotMatch(src, /apikey:\s*env\.SUPABASE_ANON_KEY,\s*\r?\n\s*Authorization:\s*`Bearer \$\{env\.SUPABASE_SERVICE_ROLE_KEY\}`/, f);
  }
});

test('worker configs use publishable keys, not legacy anon JWTs', () => {
  for (const w of workers) {
    const toml = read(`workers/${w}/wrangler.toml`);
    for (const m of toml.matchAll(/SUPABASE_ANON_KEY"?\s*=\s*"([^"]*)"/g)) {
      assert.match(m[1], /^sb_publishable_/, `${w} ships a non-publishable anon key`);
    }
  }
});

test('the site only uses the publishable key (legacy keys are disabled)', () => {
  for (const f of ['js/api/supabase.js', 'js/api/presence.js', 'js/api/progression.js', 'js/config/public.js']) {
    assert.doesNotMatch(read(f), /anonKey|eyJhbGciOi/, f);
  }
});
