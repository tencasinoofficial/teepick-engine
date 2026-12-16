// /ai — a plain HTML page (no scripts) that a person or an AI with a web browser can read and check by comparing strings.
'use strict';
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const iso = ms => ms ? new Date(ms).toISOString() : '';

function focusBlock(f) {
  if (!f) return '';
  if (f.missing) return `<h2>Round ${esc(f.game)} / slot ${f.slot}</h2><p><b>This engine has never opened this slot.</b> A round shown on teepick.net for this slot was not sealed by this engine.</p>`;
  const o = JSON.parse(f.open.msg), v = f.reveal ? JSON.parse(f.reveal.msg) : null, p = f.picks ? JSON.parse(f.picks.msg) : null;
  const row = (k, val) => `<tr><th>${esc(k)}</th><td><code>${esc(val)}</code></td></tr>`;
  return `<h2>Round ${esc(f.game)} / slot ${f.slot} (teepick round id ${f.round_id})</h2>
<p>Status: <b>${f.status === 'revealed' ? 'revealed' : 'sealed — the seed stays inside the TEE until draws_at'}</b>. Signed by key <code>${esc(o.key_id)}</code>.</p>
<table>${row('seed_hash (sealed)', o.seed_hash)}${row('opened_at (sealed at)', iso(o.opened_at))}${row('closes_at (picks close)', iso(o.closes_at))}${row('draws_at (reveal)', iso(o.draws_at))}${row('sealed before picks closed', o.opened_at < o.closes_at ? 'yes' : 'NO')}${p ? row('picks_hash (signed ' + iso(p.committed_at) + ')', p.picks_hash) : ''}${v ? row('server_seed', v.server_seed) + row('result', JSON.stringify(v.result)) + row('summary', JSON.stringify(v.summary)) + row('fair.js version', v.fair) : ''}${row('open signature', f.open.sig)}${v ? row('reveal signature', f.reveal.sig) : ''}</table>`;
}

function aiPage({ info, recent, att, focus }) {
  const I = info, base = I.public_url || '';
  const commitUrl = `${I.repo}/tree/${I.commit}`;
  const rows = (recent || []).map(r => {
    const o = JSON.parse(r.open.msg), rv = r.reveal ? JSON.parse(r.reveal.msg) : null;
    return `<tr><td>${esc(r.game)}</td><td>${r.slot}</td><td>${r.round_id}</td><td>${esc(r.status)}</td><td><code>${esc(o.seed_hash)}</code></td><td>${iso(o.opened_at)}</td><td>${iso(o.draws_at)}</td><td>${rv ? `<code>${esc(rv.server_seed)}</code>` : 'sealed until draws_at'}</td><td><a href="${esc(base)}/round?game=${esc(r.game)}&amp;slot=${r.slot}">/round</a></td></tr>`;
  }).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>teepick draw engine — verification report</title>
<meta name="viewport" content="width=device-width,initial-scale=1"><style>body{font:15px/1.55 system-ui,sans-serif;max-width:980px;margin:24px auto;padding:0 16px;color:#111}code{font:12px ui-monospace,monospace;word-break:break-all;background:#f3f3f6;padding:1px 4px;border-radius:4px}table{border-collapse:collapse;width:100%;font-size:12px}td,th{border:1px solid #ddd;padding:4px 6px;text-align:left;vertical-align:top}h2{margin-top:28px}</style></head><body>
<h1>teepick draw engine — verification report</h1>
<p>This page is served by the engine itself, from inside an Intel TDX TEE on Phala Cloud (dstack). teepick (<a href="${esc(I.site)}">${esc(I.site)}</a>) is a free community game site: no money, points have no cash value. Every round result is made here, not on the teepick web server.</p>

${focusBlock(focus)}
<h2>1. What runs here (compare these strings)</h2>
<table>
<tr><th>engine version</th><td><code>${esc(I.engine)}</code></td></tr>
<tr><th>mode</th><td><code>${esc(I.mode)}</code> (dstack = inside the TEE)</td></tr>
<tr><th>public source</th><td><a href="${esc(I.repo)}">${esc(I.repo)}</a> — commit <a href="${esc(commitUrl)}"><code>${esc(I.commit)}</code></a></td></tr>
<tr><th>git tree id of src/ as loaded</th><td><code>${esc(I.git && I.git.src_tree)}</code> — must equal the <code>src</code> entry of <a href="https://api.github.com/repos/${esc(I.repo.replace('https://github.com/', ''))}/git/trees/${esc(I.commit)}">GitHub's tree for that commit</a></td></tr>
<tr><th>git blob id of package.json</th><td><code>${esc(I.git && I.git.package_json_blob)}</code> — same page, <code>package.json</code> entry</td></tr>
<tr><th>sha256 of src/fair.js</th><td><code>${esc(I.fair_js_sha256)}</code> (${esc(I.fair)}) — the same file the site serves at <a href="${esc(I.site)}/fair.js">${esc(I.site)}/fair.js</a></td></tr>
<tr><th>TEE app id</th><td><code>${esc(I.tee && I.tee.app_id)}</code> — Phala Trust Center: ${I.tee && I.tee.trust_center ? `<a href="${esc(I.tee.trust_center)}">${esc(I.tee.trust_center)}</a>` : '-'}</td></tr>
<tr><th>compose hash (measured into RTMR3)</th><td><code>${esc(I.tee && I.tee.compose_hash)}</code> — the deployment file pins the image by digest; see <a href="${esc(base)}/attestation">/attestation</a> (appCompose)</td></tr>
<tr><th>Intel quote check</th><td>${I.tee && I.tee.intel_report ? `<a href="${esc(I.tee.intel_report)}">${esc(I.tee.intel_report)}</a>` : 'pending (uploaded after start)'}</td></tr>
<tr><th>rules_hash</th><td><code>${esc(I.rules_hash)}</code> — sha256 of the published rules bundle (<a href="${esc(base)}/rules">/rules</a>: algorithm, probabilities, rewards, timing). Bound into the quote's report_data and into every round's pre-round proof.</td></tr>
<tr><th>image</th><td><code>${esc(I.image)}</code></td></tr>
<tr><th>signing key (P-256)</th><td>key_id <code>${esc(I.key.key_id)}</code><br>spki <code>${esc(I.key.spki_base64)}</code></td></tr>
<tr><th>quote report_data</th><td><code>${esc(I.report_data)}</code> = ${esc(I.report_data_rule)}. The TDX quote at <a href="${esc(base)}/attestation">/attestation</a> carries this value, so the private key was created inside this measured TEE and never leaves it.</td></tr>
<tr><th>clock</th><td>${I.clock.ok ? 'checked' : 'NOT confirmed — engine refuses to open or reveal'} (offset ${esc(I.clock.offset_ms)} ms vs ${esc((I.clock.sources || []).join(', '))})</td></tr>
</table>

<h2>2. Rules the code enforces (read <code>src/engine.js</code>, <code>src/core.js</code>)</h2>
<ol>
<li><b>Seeds come only from the TEE.</b> seed = HMAC-SHA256(master, "teepick-seed-v1|game|slot"); master is derived from a key the dstack KMS gives only to this app. Nothing secret is stored on disk and no route returns a seed early.</li>
<li><b>Sealed before picks close.</b> When the site opens a round, the engine signs an <i>open</i> message with seed_hash = sha256(seed). This happens before picks open.</li>
<li><b>One round per slot.</b> A slot (game, slot number) can be bound to one round id only. A second open with a different id is refused ("BOUND"). The same slot always has the same seed, so a restart cannot draw it again.</li>
<li><b>Timing.</b> draws_at = slot × cycle; open only between opens_at and closes_at; the picks hash only between closes_at and draws_at; the seed is revealed only at or after draws_at, publicly, at <code>/round</code>, with no token. The site cannot hide a result: every opened round is listed at <code>/rounds</code>.</li>
<li><b>Picks are committed before the reveal.</b> After picks close the site sends sha256 of all picks; the engine signs it and puts it into the reveal message.</li>
<li><b>Result.</b> result = fair.compute(game, round_id, seed) from <code>src/fair.js</code> (${esc(I.fair)}), the same file as ${esc(I.site)}/fair.js.</li>
<li><b>What the site operator can still do:</b> void a round (voids are listed publicly on teepick.net with a reason), and decide which picks to accept before the picks hash is committed. It cannot choose, see early, or change any seed or result.</li>
</ol>

<h2>3. Check one round yourself</h2>
<ol>
<li>Open <code>${esc(base)}/round?game=GAME&amp;slot=SLOT</code>. Take <code>open.msg</code>, <code>open.sig</code>, <code>reveal.msg</code>, <code>reveal.sig</code>.</li>
<li>Verify both signatures with the P-256 key above (WebCrypto: importKey("spki"), verify ECDSA SHA-256; signature is raw r||s base64). The verify page on teepick.net does this in your browser.</li>
<li>Check sha256(reveal.server_seed) = open.seed_hash, and that open.opened_at &lt; open.closes_at.</li>
<li>Run fair.compute(game, round_id, server_seed) (teepick.net/verify does it) and compare with reveal.result.</li>
<li>Compare the same round on teepick.net (<a href="${esc(I.site)}/.well-known/teepick.json">${esc(I.site)}/.well-known/teepick.json</a>): seed_hash, server_seed and result must be identical strings.</li>
</ol>
<p>Full automatic check of this deployment: <code>git clone ${esc(I.repo)} &amp;&amp; cd teepick-engine &amp;&amp; git checkout ${esc(I.commit)} &amp;&amp; node tools/check-deployment.mjs ${esc(base)}</code></p>

<h2>4. Latest rounds</h2>
<table><tr><th>game</th><th>slot</th><th>round id</th><th>status</th><th>seed_hash (sealed)</th><th>opened</th><th>draws</th><th>server_seed</th><th>raw</th></tr>${rows}</table>
<p>Engine time ${esc(iso(I.now))}. JSON: <a href="${esc(base)}/info">/info</a> · <a href="${esc(base)}/rounds">/rounds</a> · <a href="${esc(base)}/attestation">/attestation</a> · <a href="${esc(base)}/.well-known/teepick-engine.json">/.well-known/teepick-engine.json</a></p>
</body></html>`;
}
module.exports = { aiPage };
