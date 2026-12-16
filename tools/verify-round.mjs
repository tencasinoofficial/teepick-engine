#!/usr/bin/env node
// Verify one teepick round straight from the engine, trusting nothing but this repository and the TEE attestation.
//   node tools/verify-round.mjs <engine address> <game> <slot>
// Checks: open and reveal signatures (engine P-256 key), sha256(seed) = sealed seed_hash, sealed before picks closed,
// result = fair.compute(game, round_id, seed) using src/fair.js, picks commitment signed before the reveal,
// and the same values on https://teepick.net.
import { createHash, createPublicKey, verify } from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const fair = require('../src/fair.js');
const [BASE, game, slot] = [String(process.argv[2] || '').replace(/\/+$/, ''), process.argv[3], process.argv[4]];
if (!BASE || !game || !slot) { console.error('usage: node tools/verify-round.mjs <engine address> <game> <slot>'); process.exit(2); }
const sha256 = s => createHash('sha256').update(s, 'utf8').digest('hex');
let failed = 0; const step = (ok, name, d) => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${d ? '\n      ' + d : ''}`); };
const info = await (await fetch(BASE + '/info')).json();
const key = createPublicKey({ key: Buffer.from(info.key.spki_base64, 'base64'), format: 'der', type: 'spki' });
const ver = (m, s) => verify('sha256', Buffer.from(m, 'utf8'), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64'));
const r = await (await fetch(`${BASE}/round?game=${game}&slot=${slot}`)).json();
if (!r.open) { console.error('round not found', r); process.exit(1); }
const o = JSON.parse(r.open.msg);
step(ver(r.open.msg, r.open.sig), 'open message signed by the engine key', `key_id ${info.key.key_id}`);
step(o.opened_at < o.closes_at, 'sealed before picks closed', `opened ${new Date(o.opened_at).toISOString()} · closes ${new Date(o.closes_at).toISOString()}`);
if (!r.reveal) { console.log(`\nsealed: seed_hash ${o.seed_hash} — revealed at ${new Date(o.draws_at).toISOString()}`); process.exit(failed ? 1 : 0); }
const v = JSON.parse(r.reveal.msg);
step(ver(r.reveal.msg, r.reveal.sig), 'reveal message signed by the engine key');
step(sha256(v.server_seed) === o.seed_hash && v.seed_hash === o.seed_hash, 'sha256(server_seed) = sealed seed_hash', o.seed_hash);
const c = await fair.compute(game, v.round_id, v.server_seed);
step(fair.canon(c.result) === fair.canon(v.result) && fair.canon(c.summary) === fair.canon(v.summary), 'result = fair.compute(game, round_id, server_seed)', JSON.stringify(c.result));
if (r.picks) { const p = JSON.parse(r.picks.msg); step(ver(r.picks.msg, r.picks.sig) && p.committed_at < v.revealed_at && p.picks_hash === v.picks_hash, 'picks hash signed before the reveal', p.picks_hash); }
try {
  const s = await (await fetch(`https://teepick.net/api/rounds/${v.round_id}`)).json();
  const sr = s.round || {};
  step(sr.seed_hash === o.seed_hash && sr.server_seed === v.server_seed && fair.canon(sr.result) === fair.canon(v.result), 'teepick.net shows the same seed_hash, seed and result', `round ${v.round_id}`);
} catch (e) { step(false, 'teepick.net comparison', e.message); }
console.log(failed ? `\n${failed} check(s) FAILED` : '\nround verified');
process.exit(failed ? 1 : 0);
