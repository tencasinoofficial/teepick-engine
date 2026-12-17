// The published rules of every teepick game, as one machine-readable bundle.
// rules_hash = sha256(canon(bundle)) is put into the TEE quote's report_data and into every signed round, so
// "this round runs on exactly these rules" is proven before anyone picks. Anyone can rebuild the bundle with
// `node tools/rules.mjs` from this repository and compare the hash.
// Probabilities are exact counts (fractions as "count/total" strings), computed from the algorithm in src/fair.js.
'use strict';
const crypto = require('crypto');
const fair = require('./fair.js');
const { GAMES } = require('./games.js');

const frac = (c, t) => `${c}/${t}`;
// number of k-subsets of {1..n} for every sum (exact, BigInt)
function subsetSums(n, k) {
  const max = n * (n + 1) / 2;
  let dp = Array.from({ length: k + 1 }, () => new Map()); dp[0].set(0, 1n);
  for (let x = 1; x <= n; x++) for (let j = Math.min(k, x); j >= 1; j--) for (const [s, c] of dp[j - 1]) dp[j].set(s + x, (dp[j].get(s + x) || 0n) + c);
  return { counts: dp[k], max };
}
function sumMarkets(n, k, defs) {
  const { counts } = subsetSums(n, k); let total = 0n; for (const c of counts.values()) total += c;
  const out = {};
  for (const [m, fn] of Object.entries(defs)) { const acc = {}; for (const [s, c] of counts) { const v = fn(s); acc[v] = (acc[v] || 0n) + c; } out[m] = Object.fromEntries(Object.keys(acc).sort().map(v => [v, frac(acc[v], total)])); }
  return out;
}
const oe = n => n % 2 ? 'odd' : 'even';
const U32 = 4294967296n;
// crash = max(1, floor(100/(1-u))/100), u = k/2^32 → crash ≥ p/q ⇔ k ≥ 2^32·(p−q)/p
function crashAtLeast(p, q) { const num = U32 * BigInt(p - q), d = BigInt(p); const kmin = (num + d - 1n) / d; return frac(U32 - kmin, U32); }

function bundle() {
  const wheelCounts = {}; for (const s of fair.WHEEL_LAYOUT) wheelCounts[s] = (wheelCounts[s] || 0) + 1;
  const probability = {
    ball: {
      pb_oe: { odd: frac(5, 10), even: frac(5, 10) }, pb_uo: { under: frac(5, 10), over: frac(5, 10) },
      ...sumMarkets(28, 5, { nb_oe: oe, nb_uo: s => s <= 72 ? 'under' : 'over', nb_size: s => s <= 64 ? 'small' : s <= 80 ? 'mid' : 'large' })
    },
    ladder: { start: { left: frac(1, 2), right: frac(1, 2) }, lines: { 3: frac(1, 2), 4: frac(1, 2) }, oe: { odd: frac(1, 2), even: frac(1, 2) }, combo: { L3E: frac(1, 4), L4O: frac(1, 4), R3O: frac(1, 4), R4E: frac(1, 4) } },
    number: sumMarkets(80, 20, { sum_oe: oe, sum_uo: s => s <= 810 ? 'under' : 'over', sum_size: s => s <= 780 ? 'small' : s <= 840 ? 'mid' : 'large' }),
    race: { winner: Object.fromEntries([1, 2, 3, 4, 5, 6].map(i => [i, frac(1, 6)])), win_oe: { odd: frac(3, 6), even: frac(3, 6) }, win_uo: { under: frac(3, 6), over: frac(3, 6) } },
    wheel: { seg: Object.fromEntries(Object.keys(wheelCounts).sort().map(k => [k, frac(wheelCounts[k], 54)])) },
    crash: { target: { '1.5': crashAtLeast(3, 2), 2: crashAtLeast(2, 1), 5: crashAtLeast(5, 1), 10: crashAtLeast(10, 1) } }
  };
  probability.speedball = probability.ball; probability.studioball = probability.ball;
  const algorithm = {
    rng: 'h(i) = HMAC-SHA256(key = server_seed as UTF-8 hex text, msg = "teepick:" + game + ":" + round_id + ":" + i); bytes read 4 at a time as big-endian u32; int(n) by rejection sampling (u < floor(2^32/n)*n → u mod n); shuffle = Fisher-Yates from the end',
    ball: 'shuffle 1..28, first 5 = normal balls; power = int(10); sum = sum of 5',
    speedball: 'same as ball (game name in the HMAC message, so results differ per game)',
    studioball: 'same as ball (game name in the HMAC message, so results differ per game)',
    ladder: 'start = int(2)==0 ? left : right; lines = int(2)==0 ? 3 : 4; odd if (left,4) or (right,3)',
    number: 'shuffle 1..80, first 20 sorted; sum',
    race: 'shuffle 1..6 = finishing order; winner = first',
    wheel: 'stop = int(54); segment = layout[stop]',
    crash: 'u = u32/2^32; crash = max(1, floor(100/(1-u))/100), capped at 1000; target t hits if crash >= t',
    seed: 'server_seed = HMAC-SHA256(TEE master key, "teepick-seed-v1|" + game + "|" + slot), made only inside the TEE; seed_hash = sha256(server_seed as UTF-8 text)'
  };
  const markets = {};
  for (const [g, ms] of Object.entries(fair.MARKETS)) markets[g] = Object.fromEntries(Object.entries(ms).map(([m, d]) => [m, { label: d.label, choices: d.choices.map(c => c[0]), reward_points: d.reward }]));
  return {
    name: 'teepick game rules', fair_version: fair.VERSION,
    fair_js_sha256: crypto.createHash('sha256').update(require('fs').readFileSync(require('path').join(__dirname, 'fair.js'))).digest('hex'),
    timing: Object.fromEntries(Object.entries(GAMES).map(([g, t]) => [g, { ...t, draws_at: 'slot * cycle_sec * 1000 (Unix ms)', opens_at: 'draws_at - cycle_sec*1000', closes_at: 'draws_at - close_before_sec*1000' }])),
    algorithm, markets, probability, wheel_layout: fair.WHEEL_LAYOUT, racers: fair.RACERS.slice(1),
    points: 'Picks are free. Points have no cash value and cannot be bought, sold or exchanged.'
  };
}
let cached = null;
function rules() { if (!cached) { const b = bundle(); cached = { bundle: b, rules_hash: crypto.createHash('sha256').update(fair.canon(b), 'utf8').digest('hex') }; } return cached; }
module.exports = { rules };
