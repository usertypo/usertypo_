// Type Fighter's 2-player referee (workers/multiplayer/src/fighter.ts): whoever
// is ahead in the shared word attacks every 2nd / 3rd letter, sized by the lead.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createFighterRoom, startFighterRound, applyFighterKey, applyFighterMiss, applyFighterEx,
  FIGHT_EX_MAX, FIGHT_EX_DAMAGE, FIGHT_TIER_DAMAGE, FIGHT_HP,
} from '../workers/multiplayer/src/fighter.ts';

const players = [{ userId: 'a', name: 'A' }, { userId: 'b', name: 'B' }];
function room(words = ['abcdefgh', 'ijklmnop', 'qrstuvwx']) {
  const r = createFighterRoom('tf_test', players, words);
  r.state = 'running';
  startFighterRound(r, 1, 0);
  return r;
}
const key = (r, p, now = 1000) => applyFighterKey(r, p, r.round, r.idx, r.prog[p] + 1, now);

test('the one ahead attacks on the 2nd, then the 3rd letter, sized by the lead', () => {
  const r = room();
  assert.equal(key(r, 0).tier, 0);          // ahead by 1, charge 1
  const second = key(r, 0);                 // ahead by 2, charge 2: attack
  assert.equal(second.tier, 2);
  assert.equal(r.hp[1], FIGHT_HP - FIGHT_TIER_DAMAGE[2]);
  key(r, 0); key(r, 0);                     // charge 2 of 3 now
  const third = key(r, 0);                  // 5 ahead: tier capped at 3
  assert.equal(third.tier, 3);
});

test('losing the lead or a wrong letter empties the charge', () => {
  const r = room();
  key(r, 0);                                // A ahead, charge 1
  key(r, 1);                                // level: A's charge gone
  assert.deepEqual(r.charge, [0, 0]);
  key(r, 1);                                // B ahead by 1, charge 1
  applyFighterMiss(r, 1, r.round);
  assert.equal(r.charge[1], 0);
});

test('finishing the word first always attacks, then both move on', () => {
  const r = room(['abc', 'def']);
  key(r, 1);
  key(r, 0); key(r, 0);                     // A 2, B 1: A ahead by 1, charge 1
  const done = key(r, 0);                   // A finishes 2 ahead
  assert.equal(done.done, true);
  assert.equal(done.tier, 2);
  assert.equal(r.idx, 1);
  assert.deepEqual(r.prog, [0, 0]);
});

test('EX: 20 letters fill it; it hits hard and moves both to the next word', () => {
  const r = room(['abcdefghijklmnopqrstuvwxyz', 'next']);
  for (let i = 0; i < FIGHT_EX_MAX; i++) key(r, 0);
  assert.equal(r.meter[0], FIGHT_EX_MAX);
  const hpBefore = r.hp[1];
  const ex = applyFighterEx(r, 0, r.round, 2000);
  assert.equal(ex.ok, true);
  assert.equal(r.hp[1], hpBefore - FIGHT_EX_DAMAGE);
  assert.equal(r.idx, 1);
  assert.equal(applyFighterKey(r, 0, r.round, 1, 1, 2100).ok, false);   // the word waits for the EX to play
  assert.equal(applyFighterKey(r, 0, r.round, 1, 1, r.nextAt).ok, true);
});
