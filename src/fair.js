/* teepick fair.js — 결과 결정 함수 (서버·브라우저 공용)
 * 같은 (game, roundId, serverSeed) 이면 어디서 계산해도 같은 결과가 나온다.
 * h(i) = HMAC_SHA256(key = serverSeed(hex 문자열의 UTF-8 바이트), msg = "teepick:" + game + ":" + roundId + ":" + i)
 * 균등 정수: h(0)h(1)… 바이트를 4바이트씩 u32(big-endian)로 읽고 거절 샘플링.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TPFair = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var VERSION = 'fair-1.1.0';

  var nodeCrypto = null;
  function nc() {
    if (nodeCrypto === null) {
      try { nodeCrypto = (typeof require === 'function') ? require('crypto') : false; } catch (e) { nodeCrypto = false; }
    }
    return nodeCrypto;
  }
  var mode = 'auto'; // 'auto' | 'node' | 'webcrypto'
  function setMode(m) { mode = m; }
  function subtle() {
    if (typeof globalThis !== 'undefined' && globalThis.crypto && globalThis.crypto.subtle) return globalThis.crypto.subtle;
    throw new Error('WebCrypto 를 쓸 수 없습니다');
  }
  function useNode() { return mode !== 'webcrypto' && !!nc(); }
  function enc(s) { return new TextEncoder().encode(s); }
  function toHex(buf) {
    var b = new Uint8Array(buf), s = '';
    for (var i = 0; i < b.length; i++) s += (b[i] < 16 ? '0' : '') + b[i].toString(16);
    return s;
  }
  function hexToBytes(h) {
    var out = new Uint8Array(h.length / 2);
    for (var i = 0; i < out.length; i++) out[i] = parseInt(h.substr(i * 2, 2), 16);
    return out;
  }

  async function sha256Hex(str) {
    if (useNode()) return nc().createHash('sha256').update(str, 'utf8').digest('hex');
    return toHex(await subtle().digest('SHA-256', enc(str)));
  }

  function makeHmac(keyStr) {
    if (useNode()) {
      var c = nc();
      return async function (msg) { return c.createHmac('sha256', Buffer.from(keyStr, 'utf8')).update(msg, 'utf8').digest('hex'); };
    }
    var keyP = subtle().importKey('raw', enc(keyStr), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return async function (msg) { var k = await keyP; return toHex(await subtle().sign('HMAC', k, enc(msg))); };
  }

  function Stream(seed, game, roundId) {
    this.hmac = makeHmac(seed);
    this.prefix = 'teepick:' + game + ':' + roundId + ':';
    this.i = 0; this.buf = new Uint8Array(0); this.pos = 0;
  }
  Stream.prototype.u32 = async function () {
    if (this.pos + 4 > this.buf.length) {
      var h = await this.hmac(this.prefix + this.i);
      this.i++;
      var nb = hexToBytes(h);
      var rest = this.buf.slice(this.pos);
      var merged = new Uint8Array(rest.length + nb.length);
      merged.set(rest, 0); merged.set(nb, rest.length);
      this.buf = merged; this.pos = 0;
    }
    var b = this.buf, p = this.pos;
    this.pos += 4;
    return ((b[p] * 16777216) + (b[p + 1] << 16) + (b[p + 2] << 8) + b[p + 3]) >>> 0;
  };
  Stream.prototype.int = async function (n) {
    var limit = Math.floor(4294967296 / n) * n;
    for (;;) {
      var u = await this.u32();
      if (u < limit) return u % n;
    }
  };
  Stream.prototype.shuffle = async function (arr) {
    for (var i = arr.length - 1; i >= 1; i--) {
      var j = await this.int(i + 1);
      var t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    }
    return arr;
  };
  function range(a, b) { var r = []; for (var i = a; i <= b; i++) r.push(i); return r; }

  // 빅 휠 54칸 고정 배열: bonus 3, gem 8, star 26, shield 17
  var WHEEL_LAYOUT = (function () {
    var L = new Array(54), i;
    for (i = 0; i < 54; i++) {
      if (i % 18 === 0) L[i] = 'bonus';
      else if (i % 18 === 6 || i % 18 === 12 || i === 21 || i === 39) L[i] = 'gem';
    }
    var k = 0;
    for (i = 0; i < 54; i++) {
      if (L[i]) continue;
      L[i] = (Math.floor((k + 1) * 17 / 43) > Math.floor(k * 17 / 43)) ? 'shield' : 'star';
      k++;
    }
    return L;
  })();
  var WHEEL_MULT = { star: 2, shield: 3, gem: 5, bonus: 20 };
  var RACERS = ['', '민트', '코랄', '노랑', '보라', '하늘', '분홍'];

  // 시장 정의: choices = [값, 한국어 표시], reward = 숫자 또는 {값: 숫자}
  var OE = [['odd', '홀'], ['even', '짝']], UO = [['under', '언더'], ['over', '오버']], SZ = [['small', '소'], ['mid', '중'], ['large', '대']];
  var MARKETS = {
    ball: {
      pb_oe: { label: '파워볼 홀짝', choices: OE, reward: 10 },
      pb_uo: { label: '파워볼 언오버', choices: UO, reward: 10 },
      nb_oe: { label: '일반볼 합 홀짝', choices: OE, reward: 10 },
      nb_uo: { label: '일반볼 합 언오버', choices: UO, reward: 10 },
      nb_size: { label: '일반볼 합 대중소', choices: SZ, reward: 15 }
    },
    ladder: {
      start: { label: '출발', choices: [['left', '좌'], ['right', '우']], reward: 10 },
      lines: { label: '줄 수', choices: [['3', '3줄'], ['4', '4줄']], reward: 10 },
      oe: { label: '결과 홀짝', choices: OE, reward: 10 },
      combo: { label: '조합', choices: [['L3E', '좌3짝'], ['L4O', '좌4홀'], ['R3O', '우3홀'], ['R4E', '우4짝']], reward: 20 }
    },
    number: {
      sum_oe: { label: '합 홀짝', choices: OE, reward: 10 },
      sum_uo: { label: '합 언오버', choices: UO, reward: 10 },
      sum_size: { label: '합 대중소', choices: SZ, reward: 15 }
    },
    race: {
      winner: { label: '1등 마스코트', choices: [['1', '1 민트'], ['2', '2 코랄'], ['3', '3 노랑'], ['4', '4 보라'], ['5', '5 하늘'], ['6', '6 분홍']], reward: 30 },
      win_oe: { label: '1등 번호 홀짝', choices: OE, reward: 10 },
      win_uo: { label: '1등 번호 언오버', choices: [['under', '언더(1–3)'], ['over', '오버(4–6)']], reward: 10 }
    },
    wheel: {
      seg: { label: '멈출 칸', choices: [['star', '별 ×2'], ['shield', '방패 ×3'], ['gem', '보석 ×5'], ['bonus', '보너스 ×20']], reward: { star: 5, shield: 8, gem: 25, bonus: 100 } }
    },
    crash: {
      target: { label: '자동 멈춤 배수', choices: [['1.5', '1.5×'], ['2', '2×'], ['5', '5×'], ['10', '10×']], reward: { '1.5': 8, '2': 10, '5': 25, '10': 50 } }
    }
  };
  // fair-1.1.0: 파워볼과 뽑기 규칙·시장·보상이 완전히 같은 변형 게임(주기만 다름). 게임 이름이 HMAC 메시지에 들어가므로 결과는 게임마다 따로 나온다.
  var BALL_LIKE = { ball: true, speedball: true, studioball: true };
  MARKETS.speedball = MARKETS.ball;
  MARKETS.studioball = MARKETS.ball;
  function reward(game, market, choice) {
    var m = MARKETS[game] && MARKETS[game][market];
    if (!m) return 0;
    return typeof m.reward === 'number' ? m.reward : (m.reward[choice] || 0);
  }
  function validChoice(game, market, choice) {
    var m = MARKETS[game] && MARKETS[game][market];
    if (!m) return false;
    for (var i = 0; i < m.choices.length; i++) if (m.choices[i][0] === choice) return true;
    return false;
  }
  function isHit(summary, market, choice) {
    var v = summary ? summary[market] : undefined;
    if (Array.isArray(v)) return v.indexOf(choice) >= 0;
    return v === choice;
  }
  function label(game, market, choice) {
    var m = MARKETS[game] && MARKETS[game][market];
    if (!m) return choice;
    for (var i = 0; i < m.choices.length; i++) if (m.choices[i][0] === choice) return m.choices[i][1];
    return choice;
  }
  function oe(n) { return n % 2 ? 'odd' : 'even'; }

  async function compute(game, roundId, serverSeed) {
    if (!/^[0-9a-f]{64}$/.test(serverSeed)) throw new Error('server_seed 형식 오류');
    var s = new Stream(serverSeed, game, String(roundId));
    var result, summary;
    if (BALL_LIKE[game] === true) {
      var pool = await s.shuffle(range(1, 28));
      var balls = pool.slice(0, 5);
      var power = await s.int(10);
      var sum = balls.reduce(function (a, b) { return a + b; }, 0);
      result = { balls: balls, power: power, sum: sum };
      summary = {
        pb_oe: oe(power), pb_uo: power <= 4 ? 'under' : 'over',
        nb_oe: oe(sum), nb_uo: sum <= 72 ? 'under' : 'over',
        nb_size: sum <= 64 ? 'small' : (sum <= 80 ? 'mid' : 'large')
      };
    } else if (game === 'ladder') {
      var start = (await s.int(2)) === 0 ? 'left' : 'right';
      var lines = (await s.int(2)) === 0 ? 3 : 4;
      var odd = (start === 'left' && lines === 4) || (start === 'right' && lines === 3);
      var res = odd ? 'odd' : 'even';
      result = { start: start, lines: lines, oe: res };
      summary = { start: start, lines: String(lines), oe: res, combo: (start === 'left' ? 'L' : 'R') + lines + (odd ? 'O' : 'E') };
    } else if (game === 'number') {
      var p = await s.shuffle(range(1, 80));
      var nums = p.slice(0, 20).sort(function (a, b) { return a - b; });
      var tot = nums.reduce(function (a, b) { return a + b; }, 0);
      result = { numbers: nums, sum: tot };
      summary = { sum_oe: oe(tot), sum_uo: tot <= 810 ? 'under' : 'over', sum_size: tot <= 780 ? 'small' : (tot <= 840 ? 'mid' : 'large') };
    } else if (game === 'race') {
      var order = await s.shuffle(range(1, 6));
      var w = order[0];
      result = { order: order, names: order.map(function (x) { return RACERS[x]; }) };
      summary = { winner: String(w), win_oe: oe(w), win_uo: w <= 3 ? 'under' : 'over' };
    } else if (game === 'wheel') {
      var stop = await s.int(54);
      var seg = WHEEL_LAYOUT[stop];
      result = { stop: stop, seg: seg, mult: WHEEL_MULT[seg] };
      summary = { seg: seg };
    } else if (game === 'crash') {
      var u = (await s.u32()) / 4294967296;
      var crash = Math.max(1, Math.floor(100 / (1 - u)) / 100);
      if (crash > 1000) crash = 1000;
      var hits = ['1.5', '2', '5', '10'].filter(function (t) { return crash >= parseFloat(t); });
      result = { crash: crash };
      summary = { target: hits };
    } else {
      throw new Error('알 수 없는 게임: ' + game);
    }
    return { result: result, summary: summary };
  }

  // 키 순서와 무관한 비교용 문자열 (MySQL JSON 은 키 순서를 바꿔 저장한다)
  function canon(v) {
    if (v === null || typeof v !== 'object') return JSON.stringify(v);
    if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
    return '{' + Object.keys(v).sort().map(function (k) { return JSON.stringify(k) + ':' + canon(v[k]); }).join(',') + '}';
  }

  async function verify(round) {
    // round: {id, game_code, seed_hash, server_seed, result, summary}
    var h = await sha256Hex(round.server_seed);
    var c = await compute(round.game_code, round.id, round.server_seed);
    return {
      seedOk: h === round.seed_hash,
      resultOk: canon(c.result) === canon(round.result) && canon(c.summary) === canon(round.summary),
      computed: c, seedHashComputed: h
    };
  }

  return {
    VERSION: VERSION, compute: compute, verify: verify, sha256Hex: sha256Hex, setMode: setMode,
    MARKETS: MARKETS, BALL_LIKE: BALL_LIKE, WHEEL_LAYOUT: WHEEL_LAYOUT, WHEEL_MULT: WHEEL_MULT, RACERS: RACERS,
    reward: reward, validChoice: validChoice, isHit: isHit, label: label, canon: canon
  };
});
