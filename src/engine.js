// teepick draw engine — the only place round seeds exist before a draw.
// The site (operator) can only: open the current slot of a game for one round id, and commit the hash of the picks after
// picks close. It can never read a seed early, choose a seed, or open a slot twice. Every reveal is public at this address.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const core = require('./core.js');
const fair = require('./fair.js');
const tee = require('./tee.js');
const { treeId, blobId } = require('./gitid.js');
const { aiPage } = require('./report.js');
const { rules } = require('./rules.js');
const RULES = rules();
const PKG = require('../package.json');

const ENGINE = 'teepick-engine-' + PKG.version;
const PORT = +(process.env.ENGINE_PORT || 8790), HOST = process.env.ENGINE_HOST || '127.0.0.1';
const MODE = process.env.ENGINE_MODE || 'dev';   // dev = test machine, dstack = inside the Phala TDX TEE
if (MODE !== 'dev' && MODE !== 'dstack') throw new Error('unknown ENGINE_MODE ' + MODE);
const DATA = process.env.ENGINE_DATA || path.join(__dirname, '..', 'data') + '/';
const TOKEN = process.env.ENGINE_TOKEN || '';
if (MODE === 'dstack' && TOKEN.length < 32) throw new Error('ENGINE_TOKEN (32+ chars) is required in dstack mode');
const COMMIT = process.env.ENGINE_COMMIT || 'unknown';
const REPO = 'tencasinoofficial/teepick-engine';
const SITE = 'https://teepick.net';
const SRC = __dirname;
const GIT = (() => { try { return { src_tree: treeId(SRC), package_json_blob: blobId(fs.readFileSync(path.join(SRC, '..', 'package.json'))) }; } catch (e) { return { error: String(e.message || e) }; } })();
const FAIR_SHA256 = crypto.createHash('sha256').update(fs.readFileSync(path.join(SRC, 'fair.js'))).digest('hex');

// ---- trusted time: the TEE's own clock is checked against two TLS time sources every minute -----------------------
// (A cloud host could try to move the VM clock forward to make the engine reveal early. Every open/commit/reveal is
//  refused while the clock is not confirmed within 3 s of both sources in the last 3 minutes.)
const TIME_SOURCES = ['https://www.cloudflare.com/cdn-cgi/trace', 'https://www.google.com/generate_204'];
const clock = { ok: MODE === 'dev', offset_ms: null, checked_at: null, sources: [] };
async function checkClock() {
  const offs = [];
  for (const u of TIME_SOURCES) {
    try {
      const t0 = Date.now(); const r = await fetch(u, { method: 'HEAD', signal: AbortSignal.timeout(8000) }); const t1 = Date.now();
      const d = Date.parse(r.headers.get('date') || ''); if (!d) continue;
      offs.push({ src: new URL(u).host, offset_ms: (d + 500) - (t0 + t1) / 2 });   // Date has 1 s resolution
    } catch { }
  }
  clock.sources = offs; clock.checked_at = Date.now();
  if (offs.length === TIME_SOURCES.length) { clock.offset_ms = Math.round(offs.reduce((a, b) => a + b.offset_ms, 0) / offs.length); clock.ok = offs.every(o => Math.abs(o.offset_ms) < 3000); }
  else clock.ok = MODE === 'dev';
}
const clockOk = () => MODE === 'dev' || (clock.ok && clock.checked_at && Date.now() - clock.checked_at < 180000);

// ---- bindings log: one line per open / picks commit, appended and fsynced before answering -------------------------
// Lives on the TEE data disk (encrypted with a key only this TEE gets). Holds only public values.
const LOG = DATA + 'rounds.jsonl';
const bind = new Map();   // "game|slot" → { open: {msg, sig}, picks: {msg, sig} | null, round_id }
function append(o) { const fd = fs.openSync(LOG, 'a', 0o600); try { fs.writeSync(fd, JSON.stringify(o) + '\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); } }
function loadLog() {
  fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
  if (!fs.existsSync(LOG)) return;
  const keep = Date.now() - 3 * 86400000, lines = fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean);
  for (const l of lines) {
    let o; try { o = JSON.parse(l); } catch { continue; }
    const k = o.game + '|' + o.slot;
    if (o.t === 'open') bind.set(k, { round_id: o.round_id, open: { msg: o.msg, sig: o.sig }, picks: null, draws_at: JSON.parse(o.msg).draws_at });
    else if (o.t === 'picks' && bind.has(k)) bind.get(k).picks = { msg: o.msg, sig: o.sig };
  }
  // compact when old lines pile up (keep 3 days)
  const old = [...bind.entries()].filter(([, b]) => b.draws_at < keep);
  if (old.length > 2000) {
    for (const [k] of old) bind.delete(k);
    const tmp = LOG + '.tmp'; const out = [];
    for (const [k, b] of bind) { const [game, slot] = k.split('|'); out.push(JSON.stringify({ t: 'open', game, slot: +slot, round_id: b.round_id, msg: b.open.msg, sig: b.open.sig })); if (b.picks) out.push(JSON.stringify({ t: 'picks', game, slot: +slot, msg: b.picks.msg, sig: b.picks.sig })); }
    fs.writeFileSync(tmp, out.join('\n') + (out.length ? '\n' : ''), { mode: 0o600 }); fs.renameSync(tmp, LOG);
  }
}

let KEY = null, MASTER = null, KEY_ID = null, SPKI = null, KEY_CHAIN = null, ATT = null, INTEL_REPORT = null, PUBLIC_URL = '', IMAGE = null;
const signMsg = msg => crypto.sign('sha256', Buffer.from(msg, 'utf8'), { key: KEY, dsaEncoding: 'ieee-p1363' }).toString('base64');
const revealCache = new Map();
async function reveal(game, slot) {
  const k = game + '|' + slot, b = bind.get(k); if (!b) return null;
  if (revealCache.has(k)) return revealCache.get(k);
  const picksHash = b.picks ? JSON.parse(b.picks.msg).picks_hash : null;
  const body = await core.revealBody({ engine: ENGINE, keyId: KEY_ID, game, slot, roundId: b.round_id, master: MASTER, picksHash, rulesHash: RULES.rules_hash });
  const msg = JSON.stringify(body), o = { msg, sig: signMsg(msg) };
  revealCache.set(k, o); if (revealCache.size > 6000) revealCache.delete(revealCache.keys().next().value);
  return o;
}
async function roundView(game, slot, now) {
  const b = bind.get(game + '|' + slot); if (!b) return null;
  const ready = core.revealReady(game, slot, now) && clockOk();
  return { game, slot, round_id: b.round_id, status: ready ? 'revealed' : 'sealed', open: b.open, picks: b.picks, reveal: ready ? await reveal(game, slot) : null };
}
async function recent(game, limit, now) {
  const out = [];
  const keys = [...bind.keys()].filter(k => !game || k.startsWith(game + '|')).sort((a, b) => bind.get(b).draws_at - bind.get(a).draws_at).slice(0, limit);
  for (const k of keys) { const [g, s] = k.split('|'); out.push(await roundView(g, +s, now)); }
  return out;
}
function info() {
  return {
    engine: ENGINE, mode: MODE, commit: COMMIT, repo: 'https://github.com/' + REPO, git: GIT, fair: fair.VERSION, fair_js_sha256: FAIR_SHA256,
    key: { alg: 'ECDSA P-256 SHA-256 (signature = IEEE P1363 r||s, base64)', key_id: KEY_ID, spki_base64: SPKI, key_id_rule: 'first 16 hex of sha256(spki_base64)' },
    rules_hash: RULES.rules_hash, rules: '/rules', rules_hash_rule: 'sha256(canonical JSON of /rules bundle: keys sorted, no spaces) — rebuild with node tools/rules.mjs',
    image: IMAGE,
    report_data: tee.reportDataFor(SPKI, RULES.rules_hash), report_data_rule: 'sha256("teepick-engine-key-v1|" + spki_base64 + "|" + rules_hash)',
    tee: ATT ? { type: ATT.type, app_id: ATT.appId, instance_id: ATT.instanceId, compose_hash: ATT.composeHash, attestation: '/attestation', intel_report: INTEL_REPORT, trust_center: ATT.appId ? `https://trust.phala.com/app/${ATT.appId}` : null } : null,
    clock: { ok: clockOk(), offset_ms: clock.offset_ms, checked_at: clock.checked_at, sources: clock.sources.map(s => s.src) },
    games: core.GAMES, site: SITE, public_url: PUBLIC_URL || null, report: '/ai', now: Date.now()
  };
}

const json = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'access-control-allow-origin': '*' }); res.end(JSON.stringify(obj)); };
const authed = req => { const a = Buffer.from(req.headers.authorization || ''), b = Buffer.from('Bearer ' + TOKEN); return !!TOKEN && a.length === b.length && crypto.timingSafeEqual(a, b); };
const readBody = req => new Promise(r => { let s = ''; req.on('data', c => { s += c; if (s.length > 1e4) req.destroy(); }); req.on('end', () => { try { r(JSON.parse(s || '{}')); } catch { r({}); } }); });

async function handle(req, res) {
  const u = new URL(req.url, 'http://x'), p = u.pathname, now = Date.now();
  if (p === '/health') return json(res, 200, { ok: true, engine: ENGINE, key_id: KEY_ID, clock_ok: clockOk(), rounds: bind.size });
  if (p === '/info' || p === '/.well-known/teepick-engine.json') return json(res, 200, p === '/info' ? info() : { ...info(), recent: await recent(null, 30, now) });
  if (p === '/rules') return json(res, 200, { rules_hash: RULES.rules_hash, bundle: RULES.bundle });
  if (p === '/attestation') return ATT ? json(res, 200, { key_id: KEY_ID, spki_base64: SPKI, key_signature_chain: KEY_CHAIN, ...ATT }) : json(res, 404, { error: 'NOT_IN_TEE', mode: MODE });
  if (p === '/round' && req.method === 'GET') {
    const game = u.searchParams.get('game'), slot = +u.searchParams.get('slot');
    if (!core.GAMES[game] || !core.isSlot(slot)) return json(res, 400, { error: 'BAD' });
    const v = await roundView(game, slot, now); return v ? json(res, 200, v) : json(res, 404, { error: 'NOT_OPENED', game, slot, times: core.times(game, slot) });
  }
  if (p === '/rounds') { const g = u.searchParams.get('game'); return json(res, 200, { engine: ENGINE, key_id: KEY_ID, now, list: await recent(core.GAMES[g] ? g : null, Math.min(200, +u.searchParams.get('limit') || 50), now) }); }
  if (p === '/' ) { res.writeHead(302, { location: '/ai' }); return res.end(); }
  if (p === '/ai' || p === '/ai.html') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'access-control-allow-origin': '*' });
    const fg = u.searchParams.get('game'), fs_ = +u.searchParams.get('slot');
    const focus = core.GAMES[fg] && core.isSlot(fs_) ? (await roundView(fg, fs_, now)) || { game: fg, slot: fs_, missing: true } : null;
    return res.end(aiPage({ info: info(), recent: await recent(null, 30, now), att: ATT, focus }));
  }
  if (p === '/round/open' && req.method === 'POST') {
    if (!authed(req)) return json(res, 401, { error: 'AUTH' });
    if (!clockOk()) return json(res, 503, { error: 'CLOCK_UNTRUSTED' });
    const b = await readBody(req), game = String(b.game || ''), slot = +b.slot, roundId = +b.round_id;
    const err = core.openError(game, slot, now) || (core.isRoundId(roundId) ? null : 'ROUND_ID');
    if (err) return json(res, 409, { error: err });
    const k = game + '|' + slot, have = bind.get(k);
    if (have) return have.round_id === roundId ? json(res, 200, { open: have.open, existing: true }) : json(res, 409, { error: 'BOUND', round_id: have.round_id, open: have.open });
    const body = core.openBody({ engine: ENGINE, keyId: KEY_ID, game, slot, roundId, master: MASTER, openedAt: now, rulesHash: RULES.rules_hash, commit: COMMIT, image: IMAGE, composeHash: ATT && ATT.composeHash });
    const msg = JSON.stringify(body), o = { msg, sig: signMsg(msg) };
    append({ t: 'open', game, slot, round_id: roundId, msg, sig: o.sig });
    bind.set(k, { round_id: roundId, open: o, picks: null, draws_at: body.draws_at });
    return json(res, 200, { open: o });
  }
  if (p === '/round/picks' && req.method === 'POST') {
    if (!authed(req)) return json(res, 401, { error: 'AUTH' });
    if (!clockOk()) return json(res, 503, { error: 'CLOCK_UNTRUSTED' });
    const b = await readBody(req), game = String(b.game || ''), slot = +b.slot, ph = String(b.picks_hash || '');
    const err = core.picksError(game, slot, now) || (/^[0-9a-f]{64}$/.test(ph) ? null : 'HASH');
    if (err) return json(res, 409, { error: err });
    const k = game + '|' + slot, have = bind.get(k); if (!have) return json(res, 404, { error: 'NOT_OPENED' });
    if (have.picks) return JSON.parse(have.picks.msg).picks_hash === ph ? json(res, 200, { picks: have.picks, existing: true }) : json(res, 409, { error: 'ALREADY_COMMITTED', picks: have.picks });
    const body = core.picksBody({ engine: ENGINE, keyId: KEY_ID, game, slot, roundId: have.round_id, seedHash: JSON.parse(have.open.msg).seed_hash, picksHash: ph, committedAt: now });
    const msg = JSON.stringify(body), o = { msg, sig: signMsg(msg) };
    append({ t: 'picks', game, slot, msg, sig: o.sig });
    have.picks = o;
    return json(res, 200, { picks: o });
  }
  json(res, 404, { error: 'NOT_FOUND' });
}

(async () => {
  const km = await tee.keyMaterial(MODE, DATA);
  const sk = tee.signingKey(km.key);
  KEY = sk.priv; SPKI = sk.spki; KEY_ID = core.sha256(SPKI).slice(0, 16); MASTER = tee.masterOf(km.key); KEY_CHAIN = km.signatureChain;
  if (MODE === 'dstack') {
    ATT = await tee.attestation(SPKI, RULES.rules_hash);
    IMAGE = (String(ATT.appCompose || '').match(/ghcr\.io\/[\w./-]+@sha256:[0-9a-f]{64}/) || [])[0] || null;
    PUBLIC_URL = ATT.appId ? `https://${ATT.appId}-${PORT}.dstack-pha1-prod5.phala.network` : '';
    // upload the quote (public data) to Phala's TEE Attestation Explorer, which checks Intel's signature
    (async () => { for (let i = 0; i < 5 && !INTEL_REPORT; i++) { try { const fd = new FormData(); fd.append('hex', String(ATT.quote).replace(/^0x/, '')); const r = await (await fetch('https://proof.t16z.com/api/upload', { method: 'POST', body: fd, signal: AbortSignal.timeout(20000) })).json(); if (r && r.success && (r.checksum || r.id)) INTEL_REPORT = `https://proof.t16z.com/reports/${r.checksum || r.id}`; } catch { } if (!INTEL_REPORT) await new Promise(r => setTimeout(r, 30000)); } })();
  }
  loadLog();
  await checkClock(); setInterval(checkClock, 60000).unref();
  http.createServer((req, res) => handle(req, res).catch(e => { console.error('[engine]', e); json(res, 500, { error: 'ENGINE' }); }))
    .listen(PORT, HOST, () => console.log(`[engine] ${ENGINE} ${MODE} ${HOST}:${PORT} key ${KEY_ID} src ${GIT.src_tree || '-'} clock ${clockOk()}`));
})().catch(e => { console.error('[engine] start failed:', e); process.exit(1); });
