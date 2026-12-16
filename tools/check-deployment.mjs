#!/usr/bin/env node
// Check that the live teepick draw engine is this repository, without trusting the operator.
//
//   git clone https://github.com/tencasinoofficial/teepick-engine && cd teepick-engine
//   node tools/check-deployment.mjs <engine address>          (Node 22+, no dependencies)
//
// 1. The TDX quote is genuine Intel (Phala TEE Attestation Explorer checks Intel's signature).
// 2. The quote's report_data = SHA-256("teepick-engine-key-v1|" + engine public key) → the signing key was made inside this TEE.
// 3. SHA-256(appCompose) = composeHash (measured into RTMR3) and the compose pins an image digest.
// 4. The GitHub Release of the engine version lists that image digest and the engine's commit; this checkout is that commit.
// 5. (and https://teepick.net/fair.js equals src/fair.js) The git ids the engine computes from the files it loaded equal this commit's src tree and package.json.
// 6. The deployment file the TEE measured is deploy/docker-compose.yml of a commit here, the only value set outside the
//    repository is ENGINE_TOKEN, and the OS image is deploy/tee-os.txt.
import { createHash } from 'node:crypto';
import { execSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = 'tencasinoofficial/teepick-engine';
const BASE = String(process.argv[2] || '').replace(/\/+$/, '');
if (!/^https?:\/\//.test(BASE)) { console.error('usage: node tools/check-deployment.mjs https://<app-id>-8790.<dstack-gateway>'); process.exit(2); }
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const sha256 = b => createHash('sha256').update(b).digest('hex');
const git = cmd => execSync(cmd, { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] }).toString();
let failed = 0;
const step = (ok, name, detail) => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '\n      ' + detail : ''}`); };

const info = await (await fetch(BASE + '/info')).json();
const a = await (await fetch(BASE + '/attestation')).json();
const version = String(info.engine || '').replace(/^teepick-engine-/, '');
console.log(`engine ${info.engine}  mode=${info.mode}  commit=${info.commit}  key=${info.key.key_id}\n`);
if (!a.quote) { step(false, 'attestation present', 'no attestation — not running in a TEE'); process.exit(1); }

// 1. Intel signature
try {
  const fd = new FormData(); fd.append('hex', String(a.quote).replace(/^0x/, ''));
  const r = await (await fetch('https://proof.t16z.com/api/upload', { method: 'POST', body: fd })).json();
  step(!!(r && r.success && r.quote && r.quote.verified !== false), 'quote is a genuine Intel TDX quote', `report: https://proof.t16z.com/reports/${r && (r.checksum || r.id)}`);
} catch (e) { step(false, 'quote is a genuine Intel TDX quote', `explorer unreachable (${e.message}) — verify with dcap-qvl instead`); }

// 2. report_data binds the signing key
const want = sha256('teepick-engine-key-v1|' + info.key.spki_base64 + '|' + info.rules_hash), q = String(a.quote).replace(/^0x/, '');
step(q.slice(1136, 1200).toLowerCase() === want && a.reportData === want && a.spki_base64 === info.key.spki_base64, 'quote report_data = SHA-256("teepick-engine-key-v1|" + engine public key + "|" + rules_hash)', want);
// 2b. the rules bundle this checkout builds = the one the engine runs (and is bound into report_data above)
{ const { createRequire } = await import('node:module'); const req = createRequire(import.meta.url); const fairM = req('../src/fair.js'); const mine = req('../src/rules.js').rules();
  const live = await (await fetch(BASE + '/rules')).json();
  step(mine.rules_hash === info.rules_hash && live.rules_hash === info.rules_hash && sha256(fairM.canon(live.bundle)) === info.rules_hash, 'rules bundle built from this checkout = the engine rules_hash (published at /rules)', info.rules_hash); }
step(sha256(info.key.spki_base64).slice(0, 16) === info.key.key_id, 'key_id = first 16 hex of SHA-256(public key)', info.key.key_id);

// 3. compose measured, image pinned by digest
step(sha256(a.appCompose) === a.composeHash, 'SHA-256(appCompose) = composeHash (measured into RTMR3)', a.composeHash);
const image = (String(a.appCompose).match(/ghcr\.io\/[\w./-]+@sha256:[0-9a-f]{64}/) || [])[0];
step(!!image, 'compose pins the image by digest', image || 'no digest-pinned image');

// 4. GitHub Release lists the image digest and the commit; this checkout is that commit
try {
  const rel = await (await fetch(`https://api.github.com/repos/${REPO}/releases/tags/v${version}`, { headers: { Accept: 'application/vnd.github+json' } })).json();
  const body = String(rel.body || ''), ok = !!image && body.includes(image) && !!info.commit && body.includes(info.commit);
  step(ok, `GitHub Release v${version} lists this image digest and commit`, `${rel.html_url || 'no release'}\n      signed provenance: gh attestation verify oci://${image} --repo ${REPO}`);
} catch (e) { step(false, `GitHub Release v${version} lists this image digest and commit`, `GitHub API unreachable (${e.message})`); }
let head = ''; try { head = git('git rev-parse HEAD').trim(); } catch { }
step(!!info.commit && head === info.commit, 'this checkout is at the engine commit', `engine ${info.commit} · checkout ${head || '(not a git checkout)'}  →  git checkout ${info.commit}`);

// 5. git ids of the loaded files
try {
  const w = { src: git(`git rev-parse ${info.commit}:src`).trim(), pkg: git(`git rev-parse ${info.commit}:package.json`).trim() };
  const ok = !!info.git && info.git.src_tree === w.src && info.git.package_json_blob === w.pkg;
  step(ok, "the git ids the engine computed from its loaded files = this commit's src tree and package.json", `engine ${info.git && info.git.src_tree} · ${info.git && info.git.package_json_blob}\n      commit ${w.src} · ${w.pkg}`);
} catch (e) { step(false, 'git ids of the loaded files', e.message); }

// 5b. the site serves the same fair.js the engine runs
try {
  const site = Buffer.from(await (await fetch('https://teepick.net/fair.js')).arrayBuffer());
  step(sha256(site) === info.fair_js_sha256, 'https://teepick.net/fair.js is byte-identical to the engine src/fair.js', info.fair_js_sha256);
} catch (e) { step(false, 'site fair.js', e.message); }

// 6. server state = repository
let app = {}; try { app = JSON.parse(a.appCompose); } catch { }
let at = null;
try { for (const c of git('git rev-list --all -- deploy/docker-compose.yml').trim().split('\n').filter(Boolean)) if (git(`git show ${c}:deploy/docker-compose.yml`) === app.docker_compose_file) { at = c; break; } } catch { }
step(!!at, 'the deployment file the TEE measured is deploy/docker-compose.yml in this repository', at ? `commit ${at}` : 'no commit has this exact file');
const envs = JSON.stringify([...(app.allowed_envs || [])].sort());
step(envs === '["ENGINE_TOKEN"]' && !app.pre_launch_script, 'nothing else is set outside the repository (only ENGINE_TOKEN, no pre-launch script)', `allowed_envs ${envs}`);
let vm = a.vmConfig; try { vm = typeof vm === 'string' ? JSON.parse(vm) : vm; } catch { vm = null; }
// a commit that has both this deployment file and this OS image in deploy/tee-os.txt
const osOf = c => { try { return (git(`git show ${c}:deploy/tee-os.txt`).split('\n').filter(l => l && !l.startsWith('#'))[0] || '').trim().split(/\s+/); } catch { return []; } };
let osAt = null, declared = [];
try {
  for (const c of git('git rev-list --all').trim().split('\n').filter(Boolean)) {
    let f = ''; try { f = git(`git show ${c}:deploy/docker-compose.yml`); } catch { continue; }
    if (f !== app.docker_compose_file) continue;
    const d = osOf(c); if (!declared.length) declared = d;
    if (vm && d[0] === vm.image && d[1] === vm.os_image_hash) { osAt = c; declared = d; break; }
  }
} catch { }
step(!!osAt && !/-dev-/.test(declared[0] || ''), `the OS image is the one in deploy/tee-os.txt (${declared[0] || 'none'}, production — no SSH debug shell)`, `TEE reports ${vm ? `${vm.image} ${vm.os_image_hash}` : 'no vm_config'}${osAt ? ` · commit ${osAt}` : ''}`);

console.log(failed ? `\n${failed} check(s) FAILED` : '\nall checks passed — the live teepick engine is this repository at this commit');
process.exit(failed ? 1 : 0);
