// TEE glue: the key material and the attestation come from the dstack guest agent (Phala Cloud, Intel TDX).
//  - GetKey: a key the dstack KMS gives only to this app (same app id → same key, after restarts and updates too).
//    The round seeds and the signing key are derived from it, so nothing secret is written to disk.
//  - GetQuote: an Intel TDX quote whose report_data = SHA-256("teepick-engine-key-v1|" + signing public key + "|" + rules_hash).
//    That binds the signing key to the measured code: only this code inside this TEE has the private key.
// No npm packages.
'use strict';
const http = require('http');
const fs = require('fs');
const crypto = require('crypto');

const SOCKETS = ['/var/run/dstack.sock', '/run/dstack.sock', '/var/run/dstack/dstack.sock', '/run/dstack/dstack.sock'];
// report_data binds the signing key AND the published rules bundle to the measured TEE.
const reportDataFor = (spkiB64, rulesHash) => crypto.createHash('sha256').update('teepick-engine-key-v1|' + spkiB64 + '|' + rulesHash).digest('hex');

function rpc(socketPath, path, payload) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload);
    const req = http.request({ socketPath, path, method: 'POST', timeout: 30000, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), host: 'dstack' } }, res => {
      const ch = []; res.on('data', c => ch.push(c));
      res.on('end', () => {
        let o; try { o = JSON.parse(Buffer.concat(ch).toString('utf8')); } catch { return reject(new Error(`dstack ${path}: bad response`)); }
        if (o && o.error) return reject(new Error(`dstack ${path}: ${typeof o.error === 'string' ? o.error : JSON.stringify(o.error)}`));
        resolve(o);
      });
    });
    req.on('timeout', () => req.destroy(new Error(`dstack ${path}: timed out`))); req.on('error', reject); req.end(body);
  });
}
const sock = () => { const s = SOCKETS.find(p => fs.existsSync(p)); if (!s) throw new Error('dstack socket not found — is /var/run/dstack.sock mounted?'); return s; };
const hexBuf = h => Buffer.from(String(h).replace(/^0x/, ''), 'hex');

// 32 bytes of key material. dstack mode: from the KMS (never leaves the TEE). dev mode: a random file (testing only).
async function keyMaterial(mode, dataDir) {
  if (mode === 'dstack') {
    const r = await rpc(sock(), '/GetKey', { path: 'teepick-engine/v1', purpose: 'round-seeds-and-signing' });
    const k = hexBuf(r.key);
    if (k.length < 32) throw new Error('dstack GetKey: short key');
    return { key: k.subarray(0, 32), signatureChain: r.signature_chain || null };
  }
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const f = dataDir + 'dev-key.hex';
  if (!fs.existsSync(f)) fs.writeFileSync(f, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  return { key: Buffer.from(fs.readFileSync(f, 'utf8').trim(), 'hex'), signatureChain: null };
}

// P-256 (ECDSA, SHA-256) signing key derived from the key material — every browser can verify it with WebCrypto.
const N = BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551');
const b64u = b => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
function signingKey(material) {
  const h = crypto.createHmac('sha256', material).update('teepick-sign-v1').digest('hex');
  const d = BigInt('0x' + h) % (N - 1n) + 1n;
  const dBuf = Buffer.from(d.toString(16).padStart(64, '0'), 'hex');
  const ecdh = crypto.createECDH('prime256v1'); ecdh.setPrivateKey(dBuf);
  const pub = ecdh.getPublicKey();   // 04 | x | y
  const priv = crypto.createPrivateKey({ key: { kty: 'EC', crv: 'P-256', d: b64u(dBuf), x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33)) }, format: 'jwk' });
  const spki = crypto.createPublicKey(priv).export({ type: 'spki', format: 'der' }).toString('base64');
  return { priv, spki };
}
const masterOf = material => crypto.createHmac('sha256', material).update('teepick-master-v1').digest();

async function attestation(spkiB64, rulesHash) {
  const s = sock(), reportData = reportDataFor(spkiB64, rulesHash);
  const q = await rpc(s, '/GetQuote', { report_data: reportData });
  let app = {};
  try {
    const info = await rpc(s, '/Info', {});
    const tcb = typeof info.tcb_info === 'string' ? JSON.parse(info.tcb_info) : (info.tcb_info || {});
    // appCompose = the app configuration the TEE measured (includes docker-compose). SHA-256(appCompose) = composeHash.
    app = { appId: info.app_id || null, instanceId: info.instance_id || null, composeHash: tcb.compose_hash || null, appCompose: tcb.app_compose || null };
  } catch { /* app info is a convenience — the quote is the proof */ }
  return { type: 'dstack-tdx', reportData, quote: q.quote, eventLog: q.event_log, vmConfig: q.vm_config || null, ...app };
}

module.exports = { keyMaterial, signingKey, masterOf, attestation, reportDataFor };
