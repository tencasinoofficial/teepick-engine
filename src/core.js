// teepick engine core — pure functions (no clock, no files, no network).
// Anyone can run these with the revealed values and get the same seed hash, result and messages.
'use strict';
const crypto = require('crypto');
const fair = require('./fair.js');
const { GAMES } = require('./games.js');

const sha256 = s => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
const isSlot = n => Number.isSafeInteger(n) && n > 0;
const isRoundId = n => Number.isSafeInteger(n) && n > 0;

function times(game, slot) {
  const g = GAMES[game];
  const draws = slot * g.cycle_sec * 1000;
  return { opens_at: draws - g.cycle_sec * 1000, closes_at: draws - g.close_before_sec * 1000, draws_at: draws };
}

// The round seed comes from a key only this TEE app can get (dstack KMS), the game and the slot.
// Same slot → same seed, so a restart can never roll a slot again; nothing secret is stored on disk.
function seedFor(master, game, slot) {
  return crypto.createHmac('sha256', master).update(`teepick-seed-v1|${game}|${slot}`).digest('hex');
}

// Window rules (all times in Unix ms).
const OPEN_EARLY_MS = 65000;   // the site creates the next round right when the previous one draws
function openError(game, slot, now) {
  if (!GAMES[game]) return 'GAME';
  if (!isSlot(slot)) return 'SLOT';
  const t = times(game, slot);
  if (now < t.opens_at - OPEN_EARLY_MS) return 'TOO_EARLY';
  if (now >= t.closes_at) return 'CLOSED';
  return null;
}
function picksError(game, slot, now) {
  if (!GAMES[game]) return 'GAME';
  if (!isSlot(slot)) return 'SLOT';
  const t = times(game, slot);
  if (now < t.closes_at) return 'NOT_CLOSED';
  if (now >= t.draws_at) return 'DRAWN';
  return null;
}
const revealReady = (game, slot, now) => now >= times(game, slot).draws_at;

// Signed messages: JSON with a fixed key order. Verifiers check the signature over the exact string.
// The pre-round proof: signed when the round opens, before anyone picks. It names the exact code, deployment and rules.
function openBody({ engine, keyId, game, slot, roundId, master, openedAt, rulesHash, commit, image, composeHash }) {
  const t = times(game, slot);
  return {
    v: 1, type: 'teepick-open', engine, key_id: keyId, game, slot, round_id: roundId,
    opens_at: t.opens_at, closes_at: t.closes_at, draws_at: t.draws_at,
    seed_hash: sha256(seedFor(master, game, slot)), opened_at: openedAt,
    rules_hash: rulesHash || null, engine_commit: commit || null, image: image || null, compose_hash: composeHash || null
  };
}
function picksBody({ engine, keyId, game, slot, roundId, seedHash, picksHash, committedAt }) {
  return { v: 1, type: 'teepick-picks', engine, key_id: keyId, game, slot, round_id: roundId, seed_hash: seedHash, picks_hash: picksHash, committed_at: committedAt };
}
async function revealBody({ engine, keyId, game, slot, roundId, master, picksHash, rulesHash }) {
  const seed = seedFor(master, game, slot);
  const c = await fair.compute(game, roundId, seed);
  return {
    v: 1, type: 'teepick-reveal', engine, key_id: keyId, game, slot, round_id: roundId,
    seed_hash: sha256(seed), server_seed: seed, fair: fair.VERSION, result: c.result, summary: c.summary,
    picks_hash: picksHash || null, rules_hash: rulesHash || null, revealed_at: times(game, slot).draws_at
  };
}

// Picks commitment (computed by the site, signed by the engine before the reveal):
//   sha256 of one line per pick "pick_id|user_id|market|choice\n", sorted by pick_id. No picks → sha256("").
function picksHashOf(picks) {
  return sha256(picks.slice().sort((a, b) => a.id - b.id).map(p => `${p.id}|${p.user_id}|${p.market}|${p.choice}\n`).join(''));
}

module.exports = { sha256, times, seedFor, openError, picksError, revealReady, openBody, picksBody, revealBody, picksHashOf, isRoundId, isSlot, OPEN_EARLY_MS, GAMES };
