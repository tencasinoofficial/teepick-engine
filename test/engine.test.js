// node test/engine.test.js — core rules, signing, and the HTTP routes in dev mode.
'use strict';
const assert = require('assert');
const crypto = require('crypto');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const core = require('../src/core.js');
const tee = require('../src/tee.js');
const fair = require('../src/fair.js');

let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };

(async () => {
  // key derivation is deterministic and gives a valid P-256 key
  const mat = Buffer.alloc(32, 7);
  const a = tee.signingKey(mat), b = tee.signingKey(mat);
  ok(a.spki === b.spki, 'same material → same key');
  const sig = crypto.sign('sha256', Buffer.from('x'), { key: a.priv, dsaEncoding: 'ieee-p1363' });
  ok(sig.length === 64, 'p1363 signature is 64 bytes');
  ok(crypto.verify('sha256', Buffer.from('x'), { key: crypto.createPublicKey({ key: Buffer.from(a.spki, 'base64'), format: 'der', type: 'spki' }), dsaEncoding: 'ieee-p1363' }, sig), 'verifies with spki');
  // WebCrypto (what browsers use) verifies the same signature
  const wk = await crypto.webcrypto.subtle.importKey('spki', Buffer.from(a.spki, 'base64'), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  ok(await crypto.webcrypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, wk, sig, Buffer.from('x')), 'webcrypto verifies');

  // seeds
  const m = tee.masterOf(mat);
  ok(core.seedFor(m, 'ball', 100) === core.seedFor(m, 'ball', 100), 'seed deterministic');
  ok(core.seedFor(m, 'ball', 100) !== core.seedFor(m, 'ball', 101), 'slot changes seed');
  ok(core.seedFor(m, 'ball', 100) !== core.seedFor(m, 'ladder', 100), 'game changes seed');

  // windows (crash: 60 s cycle, closes 10 s before)
  const slot = 30000000, t = core.times('crash', slot);
  ok(t.draws_at === slot * 60000 && t.closes_at === t.draws_at - 10000 && t.opens_at === t.draws_at - 60000, 'times');
  ok(core.openError('crash', slot, t.opens_at) === null, 'open at opens_at');
  ok(core.openError('crash', slot, t.closes_at - 1) === null, 'open just before close');
  ok(core.openError('crash', slot, t.closes_at) === 'CLOSED', 'no open after close');
  ok(core.openError('crash', slot, t.opens_at - core.OPEN_EARLY_MS - 1) === 'TOO_EARLY', 'no open too early');
  ok(core.openError('nope', slot, t.opens_at) === 'GAME', 'unknown game');
  ok(core.picksError('crash', slot, t.closes_at - 1) === 'NOT_CLOSED', 'picks only after close');
  ok(core.picksError('crash', slot, t.closes_at) === null, 'picks after close');
  ok(core.picksError('crash', slot, t.draws_at) === 'DRAWN', 'no picks after draw');
  ok(!core.revealReady('crash', slot, t.draws_at - 1) && core.revealReady('crash', slot, t.draws_at), 'reveal at draws_at');

  // open → reveal matches fair.verify (what teepick.net/verify does)
  for (const g of Object.keys(core.GAMES)) {
    const s = 9000000 + g.length;
    const o = core.openBody({ engine: 'e', keyId: 'k', game: g, slot: s, roundId: 4242, master: m, openedAt: 1 });
    const r = await core.revealBody({ engine: 'e', keyId: 'k', game: g, slot: s, roundId: 4242, master: m, picksHash: null });
    ok(o.seed_hash === r.seed_hash, g + ' seed_hash matches');
    const v = await fair.verify({ id: 4242, game_code: g, seed_hash: o.seed_hash, server_seed: r.server_seed, result: r.result, summary: r.summary });
    ok(v.seedOk && v.resultOk, g + ' fair.verify ok');
  }
  ok(core.picksHashOf([]) === core.sha256(''), 'empty picks hash');
  // rules bundle: deterministic hash, probabilities sum to 1, bound into report_data
  const R = require('../src/rules.js').rules();
  ok(/^[0-9a-f]{64}$/.test(R.rules_hash) && R.rules_hash === core.sha256(fair.canon(R.bundle)), 'rules_hash = sha256(canon(bundle))');
  for (const [g, ms] of Object.entries(R.bundle.probability)) { if (g === 'crash') continue; for (const [mk, vals] of Object.entries(ms)) { let s = 0n, t = 0n; for (const v of Object.values(vals)) { const [x, y] = v.split('/').map(BigInt); if (!t) t = y; s += x * (t / y); } ok(s === t, `${g}.${mk} probabilities sum to 1`); } }
  ok(R.bundle.probability.number.sum_oe.even.endsWith('/3535316142212174320'), 'number total = C(80,20)');
  ok(tee.reportDataFor('A', 'B') !== tee.reportDataFor('A', 'C'), 'report_data depends on rules_hash');
  ok(core.picksHashOf([{ id: 2, user_id: 1, market: 'a', choice: 'b' }, { id: 1, user_id: 3, market: 'c', choice: 'd' }]) === core.sha256('1|3|c|d\n2|1|a|b\n'), 'picks hash sorted by id');

  // HTTP routes in dev mode
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tpe-')) + '/';
  const port = 18790 + Math.floor(Math.random() * 1000);
  const env = { ...process.env, ENGINE_MODE: 'dev', ENGINE_PORT: String(port), ENGINE_DATA: dir, ENGINE_TOKEN: 'x'.repeat(40) };
  let p = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'engine.js')], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  const base = `http://127.0.0.1:${port}`;
  const wait = async () => { for (let i = 0; i < 50; i++) { try { if ((await fetch(base + '/health')).ok) return; } catch { } await new Promise(r => setTimeout(r, 100)); } throw new Error('engine did not start'); };
  await wait();
  const H = { 'content-type': 'application/json', authorization: 'Bearer ' + 'x'.repeat(40) };
  const now = Date.now(); let cs = Math.ceil(now / 60000); if (core.openError('crash', cs, now)) cs++;
  const post = (u, body, h = H) => fetch(base + u, { method: 'POST', headers: h, body: JSON.stringify(body) });
  ok((await post('/round/open', { game: 'crash', slot: cs, round_id: 77 }, { 'content-type': 'application/json' })).status === 401, 'open needs token');
  const r1 = await (await post('/round/open', { game: 'crash', slot: cs, round_id: 77 })).json();
  ok(r1.open && JSON.parse(r1.open.msg).round_id === 77, 'open ok');
  ok(JSON.parse(r1.open.msg).rules_hash === R.rules_hash, 'pre-round proof carries rules_hash');
  ok((await (await fetch(base + '/rules')).json()).rules_hash === R.rules_hash, '/rules serves the bundle');
  const r2 = await post('/round/open', { game: 'crash', slot: cs, round_id: 78 });
  ok(r2.status === 409 && (await r2.json()).error === 'BOUND', 'second round id for the slot refused');
  const r3 = await (await post('/round/open', { game: 'crash', slot: cs, round_id: 77 })).json();
  ok(r3.existing && r3.open.sig === r1.open.sig, 'same open is idempotent');
  ok((await post('/round/open', { game: 'crash', slot: cs + 5, round_id: 79 })).status === 409, 'future slot refused');
  const v = await (await fetch(`${base}/round?game=crash&slot=${cs}`)).json();
  ok(v.status === 'sealed' && v.reveal === null && !JSON.stringify(v).includes('server_seed'), 'sealed round shows no seed');
  ok((await post('/round/picks', { game: 'crash', slot: cs, picks_hash: core.sha256('') })).status === 409, 'picks hash refused before close');
  const info = await (await fetch(base + '/info')).json();
  const ver = crypto.verify('sha256', Buffer.from(r1.open.msg), { key: crypto.createPublicKey({ key: Buffer.from(info.key.spki_base64, 'base64'), format: 'der', type: 'spki' }), dsaEncoding: 'ieee-p1363' }, Buffer.from(r1.open.sig, 'base64'));
  ok(ver, 'open signature verifies with /info key');
  ok((await fetch(base + '/ai')).headers.get('content-type').startsWith('text/html'), '/ai is html');
  // restart: binding survives, key is the same
  p.kill(); await new Promise(r => p.on('exit', r));
  p = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'engine.js')], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  await wait();
  const r4 = await post('/round/open', { game: 'crash', slot: cs, round_id: 80 });
  ok(r4.status === 409, 'binding survives restart');
  ok((await (await fetch(base + '/info')).json()).key.key_id === info.key.key_id, 'same key after restart');
  p.kill();
  console.log(`ok ${n} checks`);
})().catch(e => { console.error('FAIL', e); process.exit(1); });
