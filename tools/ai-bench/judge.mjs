// 판정기: 시뮬레이터가 기록한 로봇 표본(시간순) → 사례의 기대 항목별 통과/실패.
// 좌표: 시뮬레이터 cm, 방향 heading 도(0=위쪽, 시계 방향 +). '앞' = 기준 시점의 몸 방향, '오른쪽' = 그 방향의 오른쪽.
// 구간 기본값: [첫 입력(버튼·라디오·본체 버튼) ~ 끝], 입력이 없으면 [1초 ~ 끝]. from/to 에 단계 label(또는 'run')을 줄 수 있음.
// 기준 자세 = 구간이 시작하는 시점의 로봇 자세.
const RAD = Math.PI / 180;
const f1 = (v) => (Number.isFinite(v) ? +v.toFixed(1) : v);

function prep(res) {
  const ev = res.events, S = res.samples;
  const firstInput = ev.find((e) => e.type === 'input');
  const tOf = (label) => { if (label === 'run') return 0; const e = ev.find((x) => x.label === label); if (!e) throw new Error('알 수 없는 label: ' + label); return e.t; };
  const endT = S.length ? S[S.length - 1].t : 0;
  const win = (a, dflt = {}) => {
    const from = a.from !== undefined ? tOf(a.from) : (dflt.from ?? (firstInput ? firstInput.t : 1000));
    const to = a.to !== undefined ? tOf(a.to) : (dflt.to ?? Infinity);
    const ss = S.filter((s) => s.t >= from && s.t <= to);
    let ref = S[0]; for (const s of S) { if (s.t <= from) ref = s; else break; }
    return { from, to, ss: ss.length ? ss : [ref], ref };
  };
  return { ev, S, firstInput, endT, win };
}
function frame(ref) { const h = ref.h * RAD; return (s) => ({ fwd: (s.x - ref.x) * Math.sin(h) - (s.y - ref.y) * Math.cos(h), side: (s.x - ref.x) * Math.cos(h) + (s.y - ref.y) * Math.sin(h) }); }
const angDiff = (a, b) => ((a - b) % 360 + 540) % 360 - 180;
function distToSeg(px, py, [ax, ay], [bx, by]) {
  const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy, t = L ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}
function pathLen(ss) { let p = 0; for (let i = 1; i < ss.length; i++) { const d = Math.hypot(ss[i].x - ss[i - 1].x, ss[i].y - ss[i - 1].y); if (d < 30) p += d; } return p; }
function movingMs(ss) { let m = 0; for (let i = 1; i < ss.length; i++) if (ss[i].mv) m += ss[i].t - ss[i - 1].t; return m; }

// 각 판정: (a, P, res) → { ok, detail }
const J = {
  idleBeforeInput(a, P) {
    if (!P.firstInput) return { ok: true, detail: '입력 없음(건너뜀)' };
    const ss = P.S.filter((s) => s.t <= P.firstInput.t), d = ss.length ? Math.hypot(ss[ss.length - 1].x - ss[0].x, ss[ss.length - 1].y - ss[0].y) : 0;
    const mvS = ss.find((s) => s.mv && s.t >= 250)   /* 실행 직후 0.25초는 앞 시험의 찌꺼기·시작 정리 때문에 무시 */, mv = !!mvS, turned = ss.length ? Math.abs(angDiff(ss[ss.length - 1].h, ss[0].h)) : 0;
    const ok = d <= (a.cm ?? 1.5) && !mv && turned < 3;
    return { ok, detail: ok ? '입력 전에는 가만히 있음' : `입력 전에 움직임(이동 ${f1(d)}cm, 바퀴 ${mv ? mvS.t + 'ms에 돎' : '멈춤'}, 회전 ${f1(turned)}°)` };
  },
  forward(a, P) { return peak(a, P, 'fwd', 1, '앞으로'); },
  backward(a, P) { return peak(a, P, 'fwd', -1, '뒤로'); },
  side(a, P) {
    const { ss, ref } = P.win(a), fr = frame(ref), v = ss.map((s) => fr(s).side);
    const r = Math.max(...v), l = -Math.min(...v);
    const val = a.dir === 'right' ? r : a.dir === 'left' ? l : Math.max(r, l);
    return { ok: val >= a.min, detail: `${a.dir === 'right' ? '오른쪽' : a.dir === 'left' ? '왼쪽' : '옆'}으로 최대 ${f1(val)}cm (기준 ${a.min}cm 이상)${a.dir === 'right' ? '' : ''}` };
  },
  diagonal(a, P) {
    const { ss, ref } = P.win(a), fr = frame(ref), sg = a.side === 'left' ? -1 : 1;
    const best = Math.max(...ss.map((s) => { const q = fr(s); return Math.min(q.fwd - a.fwd, sg * q.side - a.min); }));
    const last = fr(ss[ss.length - 1]);
    return { ok: best >= 0, detail: `끝 위치 앞 ${f1(last.fwd)} · ${sg < 0 ? '왼' : '오른'}쪽 ${f1(sg * last.side)}cm (둘 다 ${a.fwd}·${a.min}cm 이상이어야 대각선)` };
  },
  maxSide(a, P) { const { ss, ref } = P.win(a), fr = frame(ref), m = Math.max(...ss.map((s) => Math.abs(fr(s).side))); return { ok: m <= a.cm, detail: `옆으로 흐른 정도 최대 ${f1(m)}cm (${a.cm}cm 이하여야 직진)` }; },
  maxForward(a, P) { const { ss, ref } = P.win(a), fr = frame(ref), m = Math.max(...ss.map((s) => Math.abs(fr(s).fwd))); return { ok: m <= a.cm, detail: `앞뒤로 흐른 정도 최대 ${f1(m)}cm (${a.cm}cm 이하여야 옆걸음)` }; },
  turn(a, P) {
    const { ss, ref } = P.win(a), d = ss.map((s) => angDiff(s.h, ref.h));
    const cw = Math.max(...d), ccw = -Math.min(...d), mag = Math.max(cw, ccw);
    const val = a.dir === 'cw' ? cw : a.dir === 'ccw' ? ccw : mag;
    const okMin = a.min === undefined || val >= a.min, okMax = a.max === undefined || mag <= a.max;
    return { ok: okMin && okMax, detail: `방향 바뀜 시계 +${f1(cw)}° / 반시계 -${f1(ccw)}° (기준 ${a.min !== undefined ? a.min + '° 이상' : ''}${a.max !== undefined ? ' ' + a.max + '° 이하' : ''}${a.dir ? ', ' + a.dir : ''})` };
  },
  maxDisplacement(a, P) { const { ss, ref } = P.win(a), m = Math.max(...ss.map((s) => Math.hypot(s.x - ref.x, s.y - ref.y))); return { ok: m <= a.cm, detail: `처음 자리에서 최대 ${f1(m)}cm 떨어짐 (${a.cm}cm 이하여야 제자리)` }; },
  maxDisplacementFinal(a, P) { const { ss, ref } = P.win(a), s = ss[ss.length - 1], m = Math.hypot(s.x - ref.x, s.y - ref.y); return { ok: m <= a.cm, detail: `끝에서 처음 자리까지 ${f1(m)}cm (${a.cm}cm 이하여야 제자리로 돌아옴)` }; },
  movedAtLeast(a, P) { const { ss } = P.win(a); const p = pathLen(ss); return { ok: p >= a.cm, detail: `움직인 길 ${f1(p)}cm (${a.cm}cm 이상)` }; },
  movingTime(a, P) {
    const { ss } = P.win(a), m = movingMs(ss);
    return { ok: (a.min === undefined || m >= a.min) && (a.max === undefined || m <= a.max), detail: `바퀴/다리가 움직인 시간 ${Math.round(m)}ms (${a.min ?? 0}~${a.max ?? '∞'})` };
  },
  stopsWithin(a, P) {
    const { from } = P.win(a), t = from + a.ms;
    if (P.endT < t + 250) return { ok: false, detail: `관찰이 너무 짧음(시험 설정 오류): ${P.endT}ms < ${t + 250}ms` };
    const late = P.S.filter((s) => s.t > t && s.mv);
    const last = P.S.filter((s) => s.mv).pop();
    return { ok: late.length === 0, detail: late.length ? `${a.ms}ms 뒤에도 움직임(마지막 ${last.t - from}ms)` : `입력 후 ${last ? last.t - from : 0}ms 에 멈춤(기준 ${a.ms}ms 이내)` };
  },
  stoppedAtEnd(a, P) { const t = P.endT - (a.lastMs ?? 1000), late = P.S.filter((s) => s.t > t && s.mv); return { ok: late.length === 0, detail: late.length ? `끝에서 ${a.lastMs ?? 1000}ms 동안 아직 움직임` : '끝에서 멈춰 있음' }; },
  minDist(a, P) { const { ss } = P.win(a, { from: 0 }), m = Math.min(...ss.map((s) => s.d)); return { ok: m >= a.min, detail: `앞 물체에 가장 가까웠던 거리 ${f1(m)}cm (${a.min}cm 이상이어야 안 부딪힘)` }; },
  finalDist(a, P) { const s = P.S[P.S.length - 1]; return { ok: s.d >= a.min && s.d <= a.max, detail: `끝에서 앞 물체까지 ${f1(s.d)}cm (${a.min}~${a.max}cm 사이에 멈춰야 함)` }; },
  noBump(a, P) { const b = P.S.filter((s) => s.bump).length; return { ok: b === 0, detail: b ? `벽·물체에 ${b}번 표본 동안 부딪힘` : '부딪히지 않음' }; },
  noFall(a, P) { const f = P.S.some((s) => s.fall); return { ok: !f, detail: f ? '책상 밖으로 떨어짐' : '떨어지지 않음' }; },
  inArena(a, P, res) {
    const { w, h } = res.size, out = P.S.find((s) => s.x < 0 || s.y < 0 || s.x > w || s.y > h);
    return { ok: !out, detail: out ? `경기장(${w}×${h}) 밖으로 나감 (${f1(out.x)}, ${f1(out.y)})` : '경기장 안에 머묾' };
  },
  oled(a, P, res) {
    const hit = res.oledSeen.find((r) => r.toUpperCase().includes(String(a.contains).toUpperCase()));
    return { ok: !!hit, detail: hit ? `OLED에 "${a.contains}" 나타남` : `OLED에 "${a.contains}" 없음 (본 글: ${res.oledSeen.length ? res.oledSeen.slice(-3).join(' // ') : '아무것도 안 씀'})` };
  },
  led(a, P) { const { ss } = P.win(a, { from: 0 }), m = Math.max(...ss.map((s) => s.led)); return { ok: a.lit ? m > 0 : m === 0, detail: `마이크로비트 LED 켜진 칸 최대 ${m}개` }; },
  eyes(a, P) { const { ss } = P.win(a, { from: 0 }), on = ss.some((s) => s.hm !== 0 && s.hm !== undefined); return { ok: on, detail: on ? '눈 LED가 바뀜' : '눈 LED가 그대로(꺼짐)' }; },
  bodyLed(a, P) {
    const test = { red: ([r, g, b]) => r > 150 && g < 110 && b < 110, green: ([r, g, b]) => g > 150 && r < 110 && b < 110, blue: ([r, g, b]) => b > 150 && r < 110 && g < 110 }[a.color];
    const { ss } = P.win(a, { from: 0 }), s = ss.find((x) => x.body && test(x.body));
    return { ok: !!s, detail: s ? `몸통 불 ${a.color}` : `몸통 불이 ${a.color} 아님(마지막 ${JSON.stringify(P.S[P.S.length - 1].body)})` };
  },
  sound(a, P) { const { ss } = P.win(a, { from: 0 }), s = ss.find((x) => x.bub); return { ok: !!s, detail: s ? `소리 재생(${s.bub})` : '소리 블록이 실행되지 않음' }; },
  posture(a, P) { const { ss } = P.win(a), s = ss.find((x) => x.mode === 4 && x.post === a.value); return { ok: !!s, detail: s ? `자세 ${a.value} 취함` : `자세 ${a.value} 못 봄(모드 ${P.S[P.S.length - 1].mode}, 자세 ${P.S[P.S.length - 1].post})` }; },
  activity(a, P) {
    const { ss } = P.win(a, { from: 0 }), legs = ss.map((s) => s.leg), range = Math.max(...legs) - Math.min(...legs), mv = movingMs(ss), modes = new Set(ss.map((s) => s.mode));
    const ok = range >= 20 || mv > 500 || modes.size > 1;
    return { ok, detail: `다리 각도 변화 ${range}, 움직인 시간 ${Math.round(mv)}ms` };
  },
  followsLine(a, P, res) {
    const { ss } = P.win(a), segs = res.tracks.flat();
    if (!segs.length) return { ok: false, detail: '장면에 검은 선이 없음(시험 설정 오류)' };
    const off = Math.max(...ss.map((s) => Math.min(...segs.map(([p, q]) => distToSeg(s.x, s.y, p, q)))));
    const path = pathLen(ss);
    return { ok: off <= a.maxOff && path >= a.minPath, detail: `선에서 가장 멀었던 거리 ${f1(off)}cm (${a.maxOff} 이하), 움직인 길 ${f1(path)}cm (${a.minPath} 이상)` };
  },
  endsOnChip(a, P, res) {
    const s = P.S[P.S.length - 1], m = a.margin ?? 6, c = res.chips.find((k) => k.color === a.color);
    if (!c) return { ok: false, detail: '장면에 그 색 칩이 없음(시험 설정 오류)' };
    const dx = Math.max(c.x - s.x, 0, s.x - (c.x + c.w)), dy = Math.max(c.y - s.y, 0, s.y - (c.y + c.h)), d = Math.hypot(dx, dy);
    return { ok: d <= m, detail: `끝 자리가 ${a.color} 칩에서 ${f1(d)}cm (${m}cm 이내여야 칩 위에서 멈춤)` };
  },
};
function peak(a, P, key, sign, label) {
  const { ss, ref } = P.win(a), fr = frame(ref), v = Math.max(...ss.map((s) => sign * fr(s)[key]));
  return { ok: v >= a.min, detail: `${label} 최대 ${f1(v)}cm (기준 ${a.min}cm 이상)` };
}

export function judge(c, res) {
  const P = prep(res), out = [];
  for (const a of c.expect || []) {
    const fn = J[a.type];
    if (!fn) { out.push({ type: a.type, ok: false, detail: '알 수 없는 판정 종류' }); continue; }
    try { const r = fn(a, P, res); out.push({ type: a.type, ok: !!r.ok, detail: r.detail }); }
    catch (e) { out.push({ type: a.type, ok: false, detail: '판정 오류: ' + e.message }); }
  }
  return out;
}
export const JUDGE_TYPES = Object.keys(J);
