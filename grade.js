/* Lejon Kort – Gradering-koll (v8). Mäter centrering fram/bak från foto, helt i telefonen.
   Steg: hitta kortets 4 hörn -> rätta perspektiv till platt kort (1500x2100) -> hitta inre ram -> räkna ut %.
   Inga bilder skickas någonstans. */
'use strict';
const GKW = 1500, GKH = 2100, GKM = 48; // 2,5 x 3,5 tum (63 x 88 mm) + marginal runt kortet så kanten syns
// PSA:s centreringsgränser [betyg, fram, bak] – psacard.com/gradingstandards (PSA 10 bekräftad 2026-12-01)
const PSA_C = [[10, 55, 75], [9, 60, 90], [8, 65, 90], [7, 70, 90], [6, 80, 90], [5, 85, 90], [4, 85, 90], [3, 90, 90]];
const GK_MARGIN = 1.0; // PSA 10-läge: minst 1 procentenhet marginal till gränsen (mätosäkerhet)
const GK_Q = [
  { id: 'corners', t: 'Hörn', q: 'Är något hörn det minsta rundat, böjt eller trubbigt?' },
  { id: 'white', t: 'Vitt på kanter/hörn', q: 'Ser du minsta vita prick eller vitt slitage på kanter eller hörn – fram eller bak?' },
  { id: 'edges', t: 'Kanter', q: 'Har någon kant hack, flagor eller är ojämn/grov?' },
  { id: 'surface', t: 'Yta/repor', q: 'Ser du repor, linjer eller märken när du lutar kortet mot ljuset?' },
  { id: 'dent', t: 'Bucklor/veck', q: 'Finns minsta buckla, veck eller är kortet böjt?' },
  { id: 'print', t: 'Tryckfel', q: 'Ser du tryckfel – prickar, streck, suddigt eller förskjutet tryck?' },
  { id: 'stain', t: 'Fläckar', q: 'Finns fläckar, fingeravtryck eller smuts som inte går bort med mikrofiberduk?' }
];
const GK = { side: 'front', front: null, back: null, ans: {}, ref: null, view: 'main', sel: null, saved: false, pq: '' };
const gkFmt = v => v == null || isNaN(v) ? '–' : v.toFixed(1).replace('.', ',');
const gkSideName = s => s === 'front' ? 'Framsida' : 'Baksida';

/* ---------- matematik ---------- */
function gkSample(img, x, y, out) { // bilinjär, pixelcentrum vid +0,5
  const W = img.width, H = img.height, d = img.data;
  x -= 0.5; y -= 0.5; if (x < 0) x = 0; if (y < 0) y = 0; if (x > W - 1) x = W - 1; if (y > H - 1) y = H - 1;
  const x0 = x | 0, y0 = y | 0, x1 = Math.min(x0 + 1, W - 1), y1 = Math.min(y0 + 1, H - 1), fx = x - x0, fy = y - y0;
  const i00 = (y0 * W + x0) * 4, i10 = (y0 * W + x1) * 4, i01 = (y1 * W + x0) * 4, i11 = (y1 * W + x1) * 4;
  for (let c = 0; c < 3; c++) out[c] = (d[i00 + c] * (1 - fx) + d[i10 + c] * fx) * (1 - fy) + (d[i01 + c] * (1 - fx) + d[i11 + c] * fx) * fy;
  return out;
}
function gkOtsu(vals, n) { // vals: Float32Array 0..441
  const hist = new Float64Array(256); for (let i = 0; i < n; i++) hist[Math.min(255, vals[i] * 255 / 442 | 0)]++;
  let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sB = 0, wB = 0, best = 0, th = 0;
  for (let i = 0; i < 256; i++) { wB += hist[i]; if (!wB) continue; const wF = n - wB; if (!wF) break; sB += i * hist[i]; const mB = sB / wB, mF = (sum - sB) / wF; const v = wB * wF * (mB - mF) ** 2; if (v > best) { best = v; th = i; } }
  return (th + 0.5) * 442 / 255;
}
function gkHull(pts) { // monoton kedja
  pts = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const p of pts) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
  for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
  up.pop(); lo.pop(); return lo.concat(up);
}
function gkFitLine(pts) { // total least squares -> {cx,cy,dx,dy} (riktning enhetsvektor)
  let cx = 0, cy = 0; for (const p of pts) { cx += p[0]; cy += p[1]; } cx /= pts.length; cy /= pts.length;
  let sxx = 0, syy = 0, sxy = 0; for (const p of pts) { const x = p[0] - cx, y = p[1] - cy; sxx += x * x; syy += y * y; sxy += x * y; }
  const th = 0.5 * Math.atan2(2 * sxy, sxx - syy); return { cx, cy, dx: Math.cos(th), dy: Math.sin(th) };
}
const gkLineDist = (L, p) => (p[0] - L.cx) * (-L.dy) + (p[1] - L.cy) * L.dx;
function gkRobustLine(pts, tol) {
  if (pts.length < 6) return null; let L = gkFitLine(pts);
  for (let it = 0; it < 3; it++) {
    const r = pts.map(p => Math.abs(gkLineDist(L, p))); const s = r.slice().sort((a, b) => a - b); const mad = s[s.length >> 1] || 0;
    const lim = Math.max(tol, mad * 3); const keep = pts.filter((p, i) => r[i] <= lim); if (keep.length < 6) break; L = gkFitLine(keep); L.n = keep.length;
  }
  return L;
}
function gkIntersect(A, B) {
  const det = A.dx * (-B.dy) - A.dy * (-B.dx); if (Math.abs(det) < 1e-9) return null;
  const t = ((B.cx - A.cx) * (-B.dy) - (B.cy - A.cy) * (-B.dx)) / det; return [A.cx + A.dx * t, A.cy + A.dy * t];
}
function gkHomography(src, dst) { // dst -> src (8 parametrar)
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = dst[i], [u, v] = src[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u); A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  for (let c = 0; c < 8; c++) {
    let p = c; for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];[b[c], b[p]] = [b[p], b[c]];
    for (let r = 0; r < 8; r++) { if (r === c) continue; const f = A[r][c] / A[c][c]; for (let k = c; k < 8; k++) A[r][k] -= f * A[c][k]; b[r] -= f * b[c]; }
  }
  return b.map((v, i) => v / A[i][i]);
}
const gkDistP = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
function gkOrder(q) { // TL, TR, BR, BL (y nedåt)
  const cx = q.reduce((s, p) => s + p[0], 0) / 4, cy = q.reduce((s, p) => s + p[1], 0) / 4;
  q = q.slice().sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
  let k = 0; for (let i = 1; i < 4; i++) if (q[i][0] + q[i][1] < q[k][0] + q[k][1]) k = i;
  return [0, 1, 2, 3].map(i => q[(i + k) % 4]);
}

/* ---------- hitta kortet ---------- */
function gkDetect(full) { // full: ImageData -> {quad, bg, edgeW} eller null
  const sc = Math.min(1, 640 / Math.max(full.width, full.height));
  const w = Math.max(8, Math.round(full.width * sc)), h = Math.max(8, Math.round(full.height * sc));
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h; const cx = cv.getContext('2d');
  const tmp = document.createElement('canvas'); tmp.width = full.width; tmp.height = full.height; tmp.getContext('2d').putImageData(full, 0, 0);
  cx.imageSmoothingQuality = 'high'; cx.drawImage(tmp, 0, 0, w, h); const sm = cx.getImageData(0, 0, w, h).data;
  // bakgrundsfärg = median av kantringen
  const ring = Math.max(2, Math.round(Math.min(w, h) * 0.03)); const R = [], G = [], B = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { if (x >= ring && x < w - ring && y >= ring && y < h - ring) continue; const i = (y * w + x) * 4; R.push(sm[i]); G.push(sm[i + 1]); B.push(sm[i + 2]); }
  const med = a => { a.sort((p, q) => p - q); return a[a.length >> 1]; };
  const bg = [med(R), med(G), med(B)];
  const N = w * h, dist = new Float32Array(N);
  for (let i = 0; i < N; i++) { const j = i * 4; dist[i] = Math.hypot(sm[j] - bg[0], sm[j + 1] - bg[1], sm[j + 2] - bg[2]); }
  const th = Math.max(28, gkOtsu(dist, N) * 0.8);
  const fg = new Uint8Array(N); for (let i = 0; i < N; i++) fg[i] = dist[i] > th ? 1 : 0;
  // bakgrund = det som nås från bildkanten utan att korsa förgrund
  const reach = new Uint8Array(N); const st = [];
  const push = i => { if (!reach[i] && !fg[i]) { reach[i] = 1; st.push(i); } };
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); } for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
  while (st.length) { const i = st.pop(), x = i % w; if (x > 0) push(i - 1); if (x < w - 1) push(i + 1); if (i >= w) push(i - w); if (i < N - w) push(i + w); }
  // största sammanhängande objekt (hål fylls automatiskt)
  const lab = new Int32Array(N); let best = 0, bestN = 0, cur = 0;
  for (let s = 0; s < N; s++) {
    if (reach[s] || lab[s]) continue; cur++; let n = 0; st.push(s); lab[s] = cur;
    while (st.length) { const i = st.pop(); n++; const x = i % w; const nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]; for (const k of nb) if (k >= 0 && k < N && !reach[k] && !lab[k]) { lab[k] = cur; st.push(k); } }
    if (n > bestN) { bestN = n; best = cur; }
  }
  if (bestN < N * 0.012 || bestN > N * 0.97) return null;
  const bpts = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x; if (lab[i] !== best) continue;
    if (x === 0 || y === 0 || x === w - 1 || y === h - 1 || lab[i - 1] !== best || lab[i + 1] !== best || lab[i - w] !== best || lab[i + w] !== best) bpts.push([x + 0.5, y + 0.5]);
  }
  const hull = gkHull(bpts); if (hull.length < 4) return null;
  // minsta omslutande rektangel
  let bestA = Infinity, rect = null;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i], b = hull[(i + 1) % hull.length]; const L = Math.hypot(b[0] - a[0], b[1] - a[1]); if (L < 1e-6) continue;
    const ux = (b[0] - a[0]) / L, uy = (b[1] - a[1]) / L; let mnu = Infinity, mxu = -Infinity, mnv = Infinity, mxv = -Infinity;
    for (const p of hull) { const u = p[0] * ux + p[1] * uy, v = -p[0] * uy + p[1] * ux; if (u < mnu) mnu = u; if (u > mxu) mxu = u; if (v < mnv) mnv = v; if (v > mxv) mxv = v; }
    const A = (mxu - mnu) * (mxv - mnv); if (A < bestA) { bestA = A; rect = { ux, uy, mnu, mxu, mnv, mxv }; }
  }
  const P = (u, v) => [u * rect.ux - v * rect.uy, u * rect.uy + v * rect.ux];
  const rc = [P(rect.mnu, rect.mnv), P(rect.mxu, rect.mnv), P(rect.mxu, rect.mxv), P(rect.mnu, rect.mxv)];
  const size = Math.min(rect.mxu - rect.mnu, rect.mxv - rect.mnv);
  // linjer per sida
  const lines = [];
  for (let s = 0; s < 4; s++) {
    const a = rc[s], b = rc[(s + 1) % 4]; const L0 = { cx: a[0], cy: a[1], dx: (b[0] - a[0]) / gkDistP(a, b), dy: (b[1] - a[1]) / gkDistP(a, b) }; const len = gkDistP(a, b);
    let sel = bpts.filter(p => { const t = (p[0] - a[0]) * L0.dx + (p[1] - a[1]) * L0.dy; return t > len * 0.14 && t < len * 0.86 && Math.abs(gkLineDist(L0, p)) < size * 0.07; });
    let L = gkRobustLine(sel, 1.2); if (!L) return null;
    sel = bpts.filter(p => { const t = (p[0] - a[0]) * L0.dx + (p[1] - a[1]) * L0.dy; return t > len * 0.12 && t < len * 0.88 && Math.abs(gkLineDist(L, p)) < Math.max(2, size * 0.015); });
    L = gkRobustLine(sel, 1.0) || L; lines.push(L);
  }
  let q = []; for (let s = 0; s < 4; s++) { const p = gkIntersect(lines[(s + 3) % 4], lines[s]); if (!p) return null; q.push([p[0] / sc, p[1] / sc]); }
  q = gkOrder(q);
  const ref = gkRefine(full, q, bg); return { quad: ref ? ref.quad : q, bg, edgeW: ref ? ref.edgeW : null, coarse: q };
}
// subpixel-förfining i full upplösning längs normalen till varje kant
function gkRefine(img, q, bg) {
  const cxm = q.reduce((s, p) => s + p[0], 0) / 4, cym = q.reduce((s, p) => s + p[1], 0) / 4;
  const size = Math.min(gkDistP(q[0], q[1]), gkDistP(q[1], q[2]));
  const Rr = Math.max(8, Math.round(size * 0.02)), stp = 0.5, n = Math.round(2 * Rr / stp) + 1; const col = [0, 0, 0];
  const lines = [], widths = [];
  for (let s = 0; s < 4; s++) {
    const a = q[s], b = q[(s + 1) % 4]; const len = gkDistP(a, b); const dx = (b[0] - a[0]) / len, dy = (b[1] - a[1]) / len;
    let nx = -dy, ny = dx; const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2; if ((mx - cxm) * nx + (my - cym) * ny < 0) { nx = -nx; ny = -ny; }
    const pts = []; const d = new Float32Array(n);
    for (let k = 0; k < 64; k++) {
      const t = 0.13 + 0.74 * k / 63; const px = a[0] + dx * len * t, py = a[1] + dy * len * t;
      for (let j = 0; j < n; j++) { const sv = -Rr + j * stp; gkSample(img, px + nx * sv, py + ny * sv, col); d[j] = Math.hypot(col[0] - bg[0], col[1] - bg[1], col[2] - bg[2]); }
      const q4 = n >> 2; const inA = Array.from(d.slice(0, q4)).sort((x, y) => x - y)[q4 >> 1], outA = Array.from(d.slice(n - q4)).sort((x, y) => x - y)[q4 >> 1];
      if (inA - outA < 22) continue; const mid = (inA + outA) / 2;
      let j = n - 1; while (j > 0 && d[j] < mid) j--; if (j <= 0 || j >= n - 1) continue;
      // j = sista punkten (räknat utifrån) som är >= mid; kanten ligger mellan j och j+1
      const fr = (d[j] - mid) / ((d[j] - d[j + 1]) || 1e-6); const sx = -Rr + (j + Math.min(1, Math.max(0, fr))) * stp;
      pts.push([px + nx * sx, py + ny * sx]);
      const lo = outA + 0.1 * (inA - outA), hi = outA + 0.9 * (inA - outA); let j9 = j, j1 = j; while (j9 > 0 && d[j9] < hi) j9--; while (j1 < n - 1 && d[j1] > lo) j1++; widths.push((j1 - j9) * stp);
    }
    const L = gkRobustLine(pts, 1.5); if (!L || pts.length < 16) return null; lines.push(L);
  }
  const out = []; for (let s = 0; s < 4; s++) { const p = gkIntersect(lines[(s + 3) % 4], lines[s]); if (!p) return null; out.push(p); }
  widths.sort((x, y) => x - y);
  // kontroll: förfiningen får inte flytta hörnen orimligt
  for (let i = 0; i < 4; i++) if (gkDistP(out[i], q[i]) > size * 0.05) return null;
  return { quad: gkOrder(out), edgeW: widths.length ? widths[widths.length >> 1] : null };
}

/* ---------- platta till kortet ---------- */
function gkWarp(img, quad, land) {
  const CW = land ? GKH : GKW, CH = land ? GKW : GKH, M = GKM, W = CW + 2 * M, H = CH + 2 * M;
  const h = gkHomography(quad, [[M, M], [M + CW, M], [M + CW, M + CH], [M, M + CH]]);
  const out = new ImageData(W, H); const o = out.data, sd = img.data, SW = img.width, SH = img.height;
  for (let y = 0; y < H; y++) {
    const yy = y + 0.5;
    for (let x = 0; x < W; x++) {
      const xx = x + 0.5; const den = h[6] * xx + h[7] * yy + 1; let sx = (h[0] * xx + h[1] * yy + h[2]) / den - 0.5, sy = (h[3] * xx + h[4] * yy + h[5]) / den - 0.5;
      if (sx < 0) sx = 0; if (sy < 0) sy = 0; if (sx > SW - 1.001) sx = SW - 1.001; if (sy > SH - 1.001) sy = SH - 1.001;
      const x0 = sx | 0, y0 = sy | 0, fx = sx - x0, fy = sy - y0, i0 = (y0 * SW + x0) * 4, i1 = i0 + SW * 4, oi = (y * W + x) * 4;
      const a = (1 - fx) * (1 - fy), b = fx * (1 - fy), c = (1 - fx) * fy, e = fx * fy;
      o[oi] = sd[i0] * a + sd[i0 + 4] * b + sd[i1] * c + sd[i1 + 4] * e;
      o[oi + 1] = sd[i0 + 1] * a + sd[i0 + 5] * b + sd[i1 + 1] * c + sd[i1 + 5] * e;
      o[oi + 2] = sd[i0 + 2] * a + sd[i0 + 6] * b + sd[i1 + 2] * c + sd[i1 + 6] * e; o[oi + 3] = 255;
    }
  }
  return out;
}

/* ---------- inre ram ---------- */
function gkInnerSide(wd, side, M) {
  const W = wd.width, d = wd.data; const horiz = side === 'l' || side === 'r';
  const CW = W - 2 * M, CH = wd.height - 2 * M; const len = horiz ? CW : CH, cross = horiz ? CH : CW;
  const to = Math.round(0.24 * len), refA = Math.round(0.008 * len), refB = Math.round(0.016 * len), band = 6;
  const pos = [], widths = []; const pr = new Float32Array(to), pg = new Float32Array(to), pb = new Float32Array(to), dd = new Float32Array(to);
  for (let c0 = Math.round(0.14 * cross); c0 < 0.86 * cross - band; c0 += band) {
    for (let k = 0; k < to; k++) {
      let r = 0, g = 0, b = 0;
      for (let c = c0; c < c0 + band; c++) {
        const x = M + (horiz ? (side === 'l' ? k : CW - 1 - k) : c), y = M + (horiz ? c : (side === 't' ? k : CH - 1 - k)); const i = (y * W + x) * 4; r += d[i]; g += d[i + 1]; b += d[i + 2];
      }
      pr[k] = r / band; pg[k] = g / band; pb[k] = b / band;
    }
    let rr = 0, rg = 0, rb = 0; for (let k = refA; k <= refB; k++) { rr += pr[k]; rg += pg[k]; rb += pb[k]; } const nr = refB - refA + 1; rr /= nr; rg /= nr; rb /= nr;
    let nz = 0; for (let k = 0; k < to; k++) { dd[k] = Math.hypot(pr[k] - rr, pg[k] - rg, pb[k] - rb); if (k >= refA && k <= refB && dd[k] > nz) nz = dd[k]; }
    const T = Math.max(32, nz * 2.2); let k = -1;
    for (let j = refB + 1; j < to - 6; j++) if (dd[j] > T && dd[j + 1] > T && dd[j + 2] > T) { k = j; break; }
    if (k < 0) continue;
    let lo = 0, nl = 0; for (let j = Math.max(refA, k - 7); j <= k - 3; j++) { lo += dd[j]; nl++; } lo = nl ? lo / nl : 0;
    let hi = 0; for (let j = k; j <= Math.min(to - 1, k + 10); j++) hi = Math.max(hi, dd[j]);
    const mid = (lo + hi) / 2; let p = null;
    for (let j = Math.max(refA, k - 4); j < Math.min(to - 1, k + 10); j++) if (dd[j] < mid && dd[j + 1] >= mid) { p = j + (mid - dd[j]) / (dd[j + 1] - dd[j]) + 0.5; break; }
    if (p == null) continue; pos.push(p);
    const l10 = lo + 0.1 * (hi - lo), h90 = lo + 0.9 * (hi - lo); let a = Math.floor(p), b2 = Math.floor(p); while (a > refA && dd[a] > l10) a--; while (b2 < to - 1 && dd[b2] < h90) b2++; widths.push(b2 - a);
  }
  const tot = Math.floor((0.72 * cross) / band);
  if (pos.length < 8) return { v: null, conf: 0, n: pos.length, w: null };
  const s = pos.slice().sort((a, b) => a - b); const m = s[s.length >> 1]; const tol = Math.max(2.5, 0.0035 * len);
  const inl = pos.filter(v => Math.abs(v - m) <= tol); const v = inl.reduce((a, b) => a + b, 0) / inl.length;
  widths.sort((a, b) => a - b);
  return { v, conf: inl.length / tot, n: inl.length, w: widths[widths.length >> 1] };
}

/* ---------- kvalitet ---------- */
function gkQuality(sd) {
  const msgs = []; const q = sd.quad, M = GKM, W = sd.wd.width - M, H = sd.wd.height - M, WW = sd.wd.width;
  const top = gkDistP(q[0], q[1]), bot = gkDistP(q[3], q[2]), lef = gkDistP(q[0], q[3]), rig = gkDistP(q[1], q[2]);
  const ang = i => { const a = q[(i + 3) % 4], b = q[i], c = q[(i + 1) % 4]; const v1 = [a[0] - b[0], a[1] - b[1]], v2 = [c[0] - b[0], c[1] - b[1]]; return Math.acos((v1[0] * v2[0] + v1[1] * v2[1]) / (Math.hypot(...v1) * Math.hypot(...v2))) * 180 / Math.PI; };
  const skew = Math.max(...[0, 1, 2, 3].map(i => Math.abs(ang(i) - 90)));
  const keyst = Math.max(Math.max(top, bot) / Math.min(top, bot), Math.max(lef, rig) / Math.min(lef, rig)) - 1;
  const cardPx = Math.min((top + bot) / 2, (lef + rig) / 2);
  let lum = 0, glare = 0, n = 0; const d = sd.wd.data;
  for (let y = M + 40; y < H - 40; y += 4) for (let x = M + 40; x < W - 40; x += 4) { const i = (y * WW + x) * 4; const L = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; lum += L; if (d[i] >= 254 && d[i + 1] >= 254 && d[i + 2] >= 254) glare++; n++; }
  lum /= n; glare /= n;
  // skärpa: bredd på kanter i originalbildens pixlar
  const ws = ['l', 'r', 't', 'b'].map(k => sd.innerRes && sd.innerRes[k] && sd.innerRes[k].w).filter(v => v != null).sort((a, b) => a - b);
  const sharpW = ws.length ? ws[ws.length >> 1] * (cardPx / Math.min(W - M, H - M)) : null;
  const edgeW = sd.edgeW;
  if (!sd.found && !sd.manual) { msgs.push({ lvl: 'block', t: 'Hittade inte kortets kanter. Fota igen på mörk yta – eller tryck “Justera hörnen” och dra de 4 prickarna till kortets hörn.' }); return { msgs, block: true, keyst, skew, lum: 0, glare: 0, sharpW: null, edgeW: null, cardPx }; }
  const area = Math.abs(q.reduce((acc, p, i) => { const n = q[(i + 1) % 4]; return acc + p[0] * n[1] - n[0] * p[1]; }, 0)) / 2;
  const fill = sd.src ? area / (sd.src.width * sd.src.height) : 0;
  const asp = Math.min((top + bot) / 2, (lef + rig) / 2) / Math.max((top + bot) / 2, (lef + rig) / 2);
  if (!sd.manual && fill > 0.72) msgs.push({ lvl: 'block', t: 'Kortet fyller nästan hela bilden. Det måste synas mörk yta runt hela kortet – backa lite och fota igen.' });
  if (Math.abs(asp / (63 / 88) - 1) > 0.08) msgs.push({ lvl: 'warn', t: 'Kortets form ser ovanlig ut. Kolla att de gula linjerna ligger exakt på kortets kanter (tryck “Justera hörnen”).' });
  if (cardPx < 650) msgs.push({ lvl: 'block', t: 'Kortet är för litet i bilden. Gå närmare så kortet fyller ungefär halva bilden.' });
  if (keyst > 0.12 || skew > 8) msgs.push({ lvl: 'block', t: 'Bilden är för sned. Håll telefonen rakt ovanför kortet.' });
  else if (keyst > 0.04 || skew > 3) msgs.push({ lvl: 'warn', t: 'Lite snett fotat – appen har rättat till det. Rakare foto ger ännu säkrare mått.' });
  if (lum < 60) msgs.push({ lvl: 'block', t: 'För mörkt. Fota i bättre ljus (dagsljus vid fönster), utan blixt.' });
  else if (lum < 85) msgs.push({ lvl: 'warn', t: 'Lite mörkt – mer ljus ger säkrare mått.' });
  const blurry = (sharpW != null && sharpW > 5.5) || (edgeW != null && edgeW > 8);
  if (blurry) msgs.push({ lvl: 'block', t: 'Bilden är suddig. Håll stilla, tryck på kortet på skärmen så kameran fokuserar, och fota igen.' });
  if (glare > 0.012) msgs.push({ lvl: 'warn', t: 'Blänk/reflex på kortet. Stäng av blixten och undvik lampor rakt ovanför.' });
  return { msgs, block: msgs.some(m => m.lvl === 'block'), keyst, skew, lum, glare, sharpW, edgeW, cardPx };
}

/* ---------- mätning ---------- */
function gkMeasureInner(sd) {
  const M = GKM, CW = sd.wd.width - 2 * M, CH = sd.wd.height - 2 * M; sd.innerRes = {}; sd.inner = {}; sd.outer = { l: M, r: M + CW, t: M, b: M + CH };
  const def = { l: 0.05 * CW, r: 0.05 * CW, t: 0.04 * CH, b: 0.04 * CH };
  for (const k of ['l', 'r', 't', 'b']) { const r = gkInnerSide(sd.wd, k, M); sd.innerRes[k] = r; const v = r.v != null ? r.v : def[k]; sd.inner[k] = k === 'l' ? M + v : k === 't' ? M + v : k === 'r' ? M + CW - v : M + CH - v; }
  sd.lowConf = ['l', 'r', 't', 'b'].some(k => !(sd.innerRes[k].conf >= 0.55));
  sd.confirmed = !sd.lowConf;
}
function gkCentering(sd) {
  if (!sd || !sd.inner) return null; const o = sd.outer, i = sd.inner;
  const L = i.l - o.l, R = o.r - i.r, T = i.t - o.t, B = o.b - i.b; if (L <= 0 || R <= 0 || T <= 0 || B <= 0) return null;
  const lr = [100 * L / (L + R), 100 * R / (L + R)], tb = [100 * T / (T + B), 100 * B / (T + B)];
  return { lr, tb, worst: Math.max(lr[0], lr[1], tb[0], tb[1]), px: { L, R, T, B } };
}
function gkCap(cf, cb) { for (const [g, f, b] of PSA_C) if ((!cf || cf.worst <= f) && (!cb || cb.worst <= b)) return g; return 2; }

async function gkLoadImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const sc = Math.min(1, 3000 / Math.max(img.naturalWidth, img.naturalHeight));
    const cv = document.createElement('canvas'); cv.width = Math.round(img.naturalWidth * sc); cv.height = Math.round(img.naturalHeight * sc);
    const cx = cv.getContext('2d'); cx.imageSmoothingQuality = 'high'; cx.drawImage(img, 0, 0, cv.width, cv.height); return cv;
  } finally { URL.revokeObjectURL(url); }
}
function gkProcess(sd, quad) { // quad null = automatisk
  const full = sd.src.getContext('2d').getImageData(0, 0, sd.src.width, sd.src.height);
  if (!quad) {
    let det = null; try { det = gkDetect(full); } catch (e) { console.warn(e); }
    sd.found = !!det; sd.edgeW = det ? det.edgeW : null; sd.manual = false;
    if (det) quad = det.quad;
    else { const w = full.width, h = full.height; const cw = Math.min(w * 0.7, h * 0.7 * 0.714), ch = cw / 0.714; quad = [[(w - cw) / 2, (h - ch) / 2], [(w + cw) / 2, (h - ch) / 2], [(w + cw) / 2, (h + ch) / 2], [(w - cw) / 2, (h + ch) / 2]]; }
  }
  sd.quad = quad;
  let q = quad.slice(); for (let i = 0; i < (sd.rot || 0); i++) q = q.slice(1).concat(q.slice(0, 1));
  const wTop = (gkDistP(q[0], q[1]) + gkDistP(q[3], q[2])) / 2, hSide = (gkDistP(q[0], q[3]) + gkDistP(q[1], q[2])) / 2;
  sd.land = wTop > hSide * 1.05; sd.wq = q;
  sd.wd = gkWarp(full, q, sd.land);
  gkMeasureInner(sd); sd.q = gkQuality(sd); sd.thumbs = null;
}

/* ---------- vy ---------- */
function gkOpen(ref) {
  GK.ref = ref || null; GK.side = 'front'; GK.front = null; GK.back = null; GK.ans = {}; GK.sel = null; GK.saved = false; GK.view = LS.get('gkTipsSeen') ? 'main' : 'tips';
  let el = document.getElementById('gk'); if (!el) { el = document.createElement('div'); el.id = 'gk'; el.className = 'gk'; el.setAttribute('role', 'dialog'); document.body.appendChild(el); gkBind(el); }
  el.classList.add('show'); document.body.classList.add('lock'); gkRender();
}
function gkClose(force) {
  if (!force && (GK.front || GK.back) && !GK.saved && !confirm('Stänga Gradering-koll? Mätningen sparas inte.')) return;
  const el = document.getElementById('gk'); if (el) { el.classList.remove('show'); el.innerHTML = ''; }
  if (!document.getElementById('sheet').classList.contains('show')) document.body.classList.remove('lock');
  GK.front = GK.back = null;
  if (S.sheet && S.sheet.cardId && typeof renderCardSheet === 'function') renderCardSheet(true);
}
function gkTips() {
  return `<div class="gktips"><h2>📸 Så får du exakta mått</h2>
  <div class="gktip"><b>🖤</b><div><b>Platt på mörk yta</b><span>Ta ut kortet ur plast/toploader och lägg det platt på svart tyg eller papper.</span></div></div>
  <div class="gktip"><b>📐</b><div><b>Rakt ovanifrån</b><span>Håll telefonen rakt ovanför kortet, inte snett.</span></div></div>
  <div class="gktip"><b>🚫</b><div><b>Ingen blixt</b><span>Blixt ger blänk som döljer repor och kanter.</span></div></div>
  <div class="gktip"><b>💡</b><div><b>Bra ljus</b><span>Jämnt dagsljus, inga skuggor över kortet.</span></div></div>
  <div class="gktip"><b>🔍</b><div><b>Nära men hela kortet</b><span>Kortet fyller ungefär halva bilden, med mörk kant runt om. Håll stilla.</span></div></div>
  <button class="btn pri big full" data-gk="tipsok">Jag förstår – börja</button></div>`;
}
function gkPill(c, lim) {
  if (!c) return ''; const ok = c.worst <= lim - GK_MARGIN, edge = !ok && c.worst <= lim;
  return `<span class="gkpill ${ok ? 'ok' : edge ? 'edge' : 'bad'}">${ok ? '✓ klarar PSA 10' : edge ? '⚠ på gränsen' : '✕ för ojämnt för PSA 10'}</span>`;
}
function gkCenterRows(sd, lim) {
  const c = gkCentering(sd); if (!c) return '<div class="muted">Linjerna behöver justeras.</div>';
  const row = (lab, a, b, words) => `<div class="gkrow"><span>${lab}</span><b>${gkFmt(a)} / ${gkFmt(b)}</b><small>${words}</small></div>`;
  const cw = sd.wd.width - 2 * GKM, ch = sd.wd.height - 2 * GKM; const mmx = (sd.land ? 88 : 63) / cw, mmy = (sd.land ? 63 : 88) / ch; const mm = v => v.toFixed(2).replace('.', ',');
  return row('Vänster / Höger', c.lr[0], c.lr[1], 'kant ' + mm(c.px.L * mmx) + ' / ' + mm(c.px.R * mmx) + ' mm') + row('Topp / Botten', c.tb[0], c.tb[1], 'kant ' + mm(c.px.T * mmy) + ' / ' + mm(c.px.B * mmy) + ' mm') + `<div class="gkrow"><span>PSA 10-gräns</span><b>${lim}/${100 - lim}</b>${gkPill(c, lim)}</div>`;
}
function gkVerdict() {
  const reasons = [], missing = []; const res = {};
  for (const s of ['front', 'back']) {
    const sd = GK[s], nm = gkSideName(s), lim = s === 'front' ? 55 : 75;
    if (!sd) { missing.push(`Fota ${nm.toLowerCase()}n`); continue; }
    if (sd.busy || !sd.q) { missing.push(`${nm}: mäter…`); continue; }
    if (sd.q.block) { missing.push(`${nm}: ${sd.q.msgs.filter(m => m.lvl === 'block').map(m => m.t).join(' ')}`); continue; }
    if (!sd.confirmed) { missing.push(`${nm}: appen är osäker på de gröna linjerna – dra dem rätt och tryck “Linjerna stämmer”.`); continue; }
    const c = gkCentering(sd); res[s] = c; if (!c) { missing.push(`${nm}: justera linjerna.`); continue; }
    if (c.worst > lim) reasons.push(`${nm}: centrering ${gkFmt(c.worst)}/${gkFmt(100 - c.worst)} – PSA 10 tillåter max ${lim}/${100 - lim}.`);
    else if (c.worst > lim - GK_MARGIN) reasons.push(`${nm}: centrering ${gkFmt(c.worst)}/${gkFmt(100 - c.worst)} är för nära PSA 10-gränsen ${lim}/${100 - lim} (mätosäkerhet).`);
  }
  for (const q of GK_Q) { const a = GK.ans[q.id]; if (a === 'ja') reasons.push(`${q.t}: du såg ett fel.`); else if (a !== 'nej') missing.push(`Svara på frågan: ${q.t}`); }
  const cap = (res.front || res.back) ? gkCap(res.front, res.back) : null;
  const v = reasons.length ? 'red' : missing.length ? 'wait' : 'green';
  return { v, reasons, missing, cap, res };
}
function gkSideView() {
  const sd = GK[GK.side], nm = gkSideName(GK.side);
  if (!sd) return `<div class="gkempty"><b>${GK.side === 'front' ? '🃏' : '🔄'}</b><span>Fota <b>${nm.toLowerCase()}n</b> rakt ovanifrån på mörk yta</span></div>
    <div class="btns"><label class="btn pri big" style="flex:2">📷 Fota ${nm.toLowerCase()}n<input type="file" accept="image/*" capture="environment" hidden class="gkfile"></label><label class="btn big" style="flex:1">🖼️ Välj bild<input type="file" accept="image/*" hidden class="gkfile"></label></div>
    <button class="btn sm full" style="margin-top:8px" data-gk="tips">📸 Fototips</button>`;
  if (sd.busy) return `<div class="gkempty"><b>⏳</b><span>Mäter kortet…</span></div>`;
  const corners = GK.view === 'corners';
  const selName = { 'o.l': 'Yttre vänster', 'o.r': 'Yttre höger', 'o.t': 'Yttre topp', 'o.b': 'Yttre botten', 'i.l': 'Inre vänster', 'i.r': 'Inre höger', 'i.t': 'Inre topp', 'i.b': 'Inre botten' }[GK.sel] || '';
  const vert = GK.sel && /\.[lr]$/.test(GK.sel);
  let h = `<div class="gkcvwrap"><canvas id="gkcv"></canvas></div>`;
  if (corners) h += `<div class="muted gkhint">Dra de 4 gula prickarna exakt till kortets hörn. Förstoringsglaset visar var du är.</div><div class="btns"><button class="btn grn big" style="flex:2" data-gk="cornersok">✓ Klar</button><button class="btn" data-gk="cornersauto">↺ Automatiskt</button></div>`;
  else {
    h += `<div class="muted gkhint"><b style="color:var(--acc)">Gul</b> = kortets kant · <b style="color:var(--grn)">Grön</b> = inre ram. Dra en linje om den inte ligger exakt rätt.</div>`;
    if (GK.sel) h += `<div class="gknudge"><span>${selName}</span><button class="btn sm" data-gk="nudge" data-gv="-1">${vert ? '◀' : '▲'}</button><button class="btn sm" data-gk="nudge" data-gv="1">${vert ? '▶' : '▼'}</button><button class="btn sm" data-gk="unsel">OK</button></div>`;
    h += `<div class="btns gktools"><button class="btn sm" data-gk="corners">📐 Justera hörnen</button><button class="btn sm" data-gk="rot">↻ Vrid</button><label class="btn sm">📷 Ny bild<input type="file" accept="image/*" capture="environment" hidden class="gkfile"></label></div>`;
    h += sd.q.msgs.map(m => `<div class="${m.lvl === 'block' ? 'gkblock' : 'warn'}">${m.lvl === 'block' ? '⛔ ' : '⚠️ '}${esc(m.t)}</div>`).join('');
    if (!sd.q.block) {
      if (!sd.confirmed) h += `<div class="warn">Appen är osäker på någon grön linje. Kolla att de ligger exakt där den färgade kanten slutar.<button class="btn sm grn full" style="margin-top:8px" data-gk="confirm">✓ Linjerna stämmer</button></div>`;
      h += `<div class="gkcen" id="gknums">${gkCenterRows(sd, GK.side === 'front' ? 55 : 75)}</div>`;
    }
  }
  return h;
}
function gkZoomGrid(s) {
  const sd = GK[s]; if (!sd || !sd.wd || sd.busy) return '';
  if (!sd.thumbs) sd.thumbs = gkMakeThumbs(sd);
  return `<div class="gkzoom">${sd.thumbs.map((t, i) => `<button class="gkz ${i > 3 ? 'edge' : ''}" data-gk="zoom" data-gv="${s}:${i}"><img src="${t.src}" alt=""><span>${t.lab}</span></button>`).join('')}</div>`;
}
function gkCrop(sd, x, y, w, h, outW) {
  const tmp = document.createElement('canvas'); tmp.width = sd.wd.width; tmp.height = sd.wd.height; tmp.getContext('2d').putImageData(sd.wd, 0, 0);
  const c = document.createElement('canvas'); c.width = outW; c.height = Math.round(outW * h / w); c.getContext('2d').drawImage(tmp, x, y, w, h, 0, 0, c.width, c.height); return c.toDataURL('image/jpeg', 0.85);
}
function gkZoomBoxes(sd) {
  const W = sd.wd.width, H = sd.wd.height, z = Math.round(Math.min(W, H) * 0.15) + GKM, ew = Math.round(W * 0.5), eh = Math.round(H * 0.04) + GKM;
  return [['Övre vänster', 0, 0, z, z], ['Övre höger', W - z, 0, z, z], ['Nedre vänster', 0, H - z, z, z], ['Nedre höger', W - z, H - z, z, z],
  ['Övre kant', (W - ew) / 2, 0, ew, eh], ['Nedre kant', (W - ew) / 2, H - eh, ew, eh], ['Vänster kant', 0, (H - ew * 1.2) / 2, eh, ew * 1.2], ['Höger kant', W - eh, (H - ew * 1.2) / 2, eh, ew * 1.2]];
}
function gkMakeThumbs(sd) { return gkZoomBoxes(sd).map(([lab, x, y, w, h]) => ({ lab, src: gkCrop(sd, x, y, w, h, w > h ? 360 : Math.round(360 * w / h) || 60) })); }
function gkRender() {
  const el = document.getElementById('gk'); if (!el) return; const st = el.scrollTop;
  const head = `<div class="gkhead"><button class="gkx" data-gk="close" aria-label="Stäng">✕</button><b>🔍 Gradering-koll</b><span class="chip y">PSA 10-läge</span></div>`;
  if (GK.view === 'tips') { el.innerHTML = head + `<div class="gkbody">${gkTips()}</div>`; return; }
  if (GK.view === 'zoomimg') { el.innerHTML = head + `<div class="gkbody"><div class="gkbig"><img src="${GK.zimg}" alt=""></div><div class="muted" style="margin:8px 2px">${esc(GK.zlab)} – leta efter vita prickar, hack, böjda hörn och repor.</div><button class="btn pri full" data-gk="back">‹ Tillbaka</button></div>`; return; }
  if (GK.view === 'save') { el.innerHTML = head + `<div class="gkbody">${gkSaveView()}</div>`; const i = $('#gkpq'); if (i && GK.focusQ) { i.focus(); i.setSelectionRange(i.value.length, i.value.length); } return; }
  const ref = GK.ref ? gkRefLabel(GK.ref) : '';
  const tab = s => `<button data-gk="side" data-gv="${s}" class="${GK.side === s ? 'on' : ''}">${gkSideName(s)} ${GK[s] && !GK[s].busy ? (GK[s].q.block ? '⛔' : '✓') : ''}</button>`;
  const vd = gkVerdict();
  let h = head + `<div class="gkbody">`;
  if (ref) h += `<div class="gkref">🃏 ${esc(ref)}</div>`;
  h += `<p class="lead">Kolla kortet innan du skickar det. Strikt läge: bara om <b>allt</b> klarar PSA 10 blir det grönt.</p>`;
  h += `<div class="seg">${tab('front')}${tab('back')}</div><div class="card">${gkSideView()}</div>`;
  if (GK.view !== 'corners') {
    if (GK.front || GK.back) {
      h += `<div class="sec">Centrering – båda sidor</div><div class="card gksum">`;
      for (const s of ['front', 'back']) { const sd = GK[s]; const c = sd && !sd.busy && !sd.q.block ? gkCentering(sd) : null; const lim = s === 'front' ? 55 : 75; h += `<div class="gkrow"><span>${gkSideName(s)}</span><b>${c ? 'V/H ' + gkFmt(c.lr[0]) + '/' + gkFmt(c.lr[1]) + ' · T/B ' + gkFmt(c.tb[0]) + '/' + gkFmt(c.tb[1]) : sd ? (sd.busy ? 'mäter…' : 'ta nytt foto') : 'inte fotad'}</b>${c ? gkPill(c, lim) : ''}</div>`; }
      if (vd.cap) h += `<div class="gkcap">Max möjliga PSA-betyg pga centrering: <b>PSA ${vd.cap}</b></div>`;
      h += `<div class="muted">PSA 10: max 55/45 fram och 75/25 bak (<a href="https://www.psacard.com/gradingstandards" target="_blank" rel="noopener">PSA:s graderingsregler</a>). Appen kräver ${gkFmt(GK_MARGIN)} % marginal för säkerhets skull.</div></div>`;
      h += `<div class="sec">Zooma – hörn och kanter (${gkSideName(GK.side).toLowerCase()})</div>${gkZoomGrid(GK.side) || '<div class="muted">Fota sidan först.</div>'}`;
    }
    h += `<div class="sec">Kolla själv – svara ärligt</div><div class="card gkq">${GK_Q.map(q => `<div class="gkqi"><div><b>${q.t}</b><span>${q.q}</span></div><div class="gkyn"><button data-gk="ans" data-gv="${q.id}:ja" class="${GK.ans[q.id] === 'ja' ? 'on ja' : ''}">Ja</button><button data-gk="ans" data-gv="${q.id}:nej" class="${GK.ans[q.id] === 'nej' ? 'on nej' : ''}">Nej</button></div></div>`).join('')}</div>`;
    h += gkVerdictHtml(vd);
    h += `<button class="btn ${GK.saved ? '' : 'pri'} full big" data-gk="save" ${(GK.front || GK.back) ? '' : 'disabled'}>${GK.saved ? '✓ Sparat på kortet' : '💾 Spara resultatet på kortet'}</button>`;
    h += `<div class="gkdisc">⚠️ <b>Uppskattning – ingen garanti för betyg.</b> Ingen app kan garantera vilket betyg PSA, BGS eller CGC ger. Graderaren tittar också på blankhet, tryck och helhetsintryck med förstoring.</div>`;
  }
  h += `</div>`; el.innerHTML = h; el.scrollTop = st; gkDraw();
}
function gkVerdictHtml(vd) {
  if (vd.v === 'green') return `<div class="gkverd green"><b>✅ Skicka till gradering</b><span>Allt klarar PSA 10-gränserna i appens mätning och dina svar.</span></div>`;
  if (vd.v === 'red') return `<div class="gkverd red"><b>⛔ Skicka inte</b><span>Det här hindrar PSA 10:</span><ul>${vd.reasons.map(r => `<li>${esc(r)}</li>`).join('')}</ul>${vd.missing.length ? `<span class="muted">Inte klart: ${vd.missing.length} sak${vd.missing.length > 1 ? 'er' : ''} kvar.</span>` : ''}</div>`;
  return `<div class="gkverd wait"><b>⏳ Inte klart än</b><ul>${vd.missing.map(r => `<li>${esc(r)}</li>`).join('')}</ul></div>`;
}

/* ---------- rita + dra ---------- */
let GKD = null; // dragläge
function gkDraw() {
  const cv = document.getElementById('gkcv'); const sd = GK[GK.side]; if (!cv || !sd || sd.busy) return;
  const wrap = cv.parentElement; const cssW = wrap.clientWidth || 340; const dpr = Math.min(3, window.devicePixelRatio || 1);
  const corners = GK.view === 'corners'; const iw = corners ? sd.src.width : sd.wd.width, ih = corners ? sd.src.height : sd.wd.height;
  const maxH = Math.max(260, (window.innerHeight || 700) * 0.62); let dw = cssW, dh = dw * ih / iw; if (dh > maxH) { dh = maxH; dw = dh * iw / ih; }
  cv.style.width = dw + 'px'; cv.style.height = dh + 'px'; cv.width = Math.round(dw * dpr); cv.height = Math.round(dh * dpr);
  const cx = cv.getContext('2d'); const k = cv.width / iw; GKD = GKD || {}; GKD.k = k; GKD.dpr = dpr; GKD.iw = iw; GKD.ih = ih;
  cx.imageSmoothingQuality = 'high';
  const srcCv = corners ? sd.src : gkWarpCanvas(sd);
  cx.drawImage(srcCv, 0, 0, cv.width, cv.height);
  if (corners) {
    const q = GK.cq; cx.lineWidth = 2 * dpr; cx.strokeStyle = '#ffc400'; cx.beginPath(); q.forEach((p, i) => i ? cx.lineTo(p[0] * k, p[1] * k) : cx.moveTo(p[0] * k, p[1] * k)); cx.closePath(); cx.stroke();
    q.forEach((p, i) => { cx.fillStyle = GKD.drag === i ? '#fff' : '#ffc400'; cx.beginPath(); cx.arc(p[0] * k, p[1] * k, 9 * dpr, 0, 7); cx.fill(); cx.strokeStyle = '#111'; cx.lineWidth = 2 * dpr; cx.stroke(); });
  } else {
    const o = sd.outer, i = sd.inner, W = iw, H = ih;
    const line = (key, v, vert, color) => { const sel = GK.sel === key; cx.strokeStyle = color; cx.lineWidth = (sel ? 3 : 1.5) * dpr; cx.setLineDash(sel ? [] : [6 * dpr, 4 * dpr]); cx.beginPath(); if (vert) { cx.moveTo(v * k, 0); cx.lineTo(v * k, H * k); } else { cx.moveTo(0, v * k); cx.lineTo(W * k, v * k); } cx.stroke(); cx.setLineDash([]); };
    line('o.l', o.l, 1, '#ffc400'); line('o.r', o.r, 1, '#ffc400'); line('o.t', o.t, 0, '#ffc400'); line('o.b', o.b, 0, '#ffc400');
    line('i.l', i.l, 1, '#3ccf8e'); line('i.r', i.r, 1, '#3ccf8e'); line('i.t', i.t, 0, '#3ccf8e'); line('i.b', i.b, 0, '#3ccf8e');
  }
  if (GKD.drag != null && GKD.pt) gkLoupe(cx, srcCv, k, dpr, corners);
}
function gkWarpCanvas(sd) {
  if (sd.wcv && sd.wcv._v === sd.wd) return sd.wcv;
  const c = document.createElement('canvas'); c.width = sd.wd.width; c.height = sd.wd.height; c.getContext('2d').putImageData(sd.wd, 0, 0); c._v = sd.wd; sd.wcv = c; return c;
}
function gkLoupe(cx, srcCv, k, dpr, corners) {
  const [px, py] = GKD.pt; const R = 62 * dpr, Z = 4; const cw = cx.canvas.width;
  const lx = px * k < cw / 2 ? cw - R - 8 * dpr : R + 8 * dpr, ly = R + 8 * dpr;
  cx.save(); cx.beginPath(); cx.arc(lx, ly, R, 0, 7); cx.clip(); cx.fillStyle = '#000'; cx.fillRect(lx - R, ly - R, 2 * R, 2 * R);
  const s = R / (k * Z); cx.drawImage(srcCv, px - s, py - s, 2 * s, 2 * s, lx - R, ly - R, 2 * R, 2 * R);
  cx.strokeStyle = 'rgba(255,255,255,.9)'; cx.lineWidth = 1 * dpr; cx.beginPath(); cx.moveTo(lx - R, ly); cx.lineTo(lx + R, ly); cx.moveTo(lx, ly - R); cx.lineTo(lx, ly + R); cx.stroke();
  if (!corners && GK.sel) { const vert = /\.[lr]$/.test(GK.sel); const sd = GK[GK.side]; const v = (GK.sel[0] === 'o' ? sd.outer : sd.inner)[GK.sel[2]]; cx.strokeStyle = GK.sel[0] === 'o' ? '#ffc400' : '#3ccf8e'; cx.lineWidth = 2 * dpr; cx.beginPath(); if (vert) { const x = lx + (v - px) * k * Z; cx.moveTo(x, ly - R); cx.lineTo(x, ly + R); } else { const y = ly + (v - py) * k * Z; cx.moveTo(lx - R, y); cx.lineTo(lx + R, y); } cx.stroke(); }
  cx.restore(); cx.strokeStyle = '#fff'; cx.lineWidth = 2 * dpr; cx.beginPath(); cx.arc(lx, ly, R, 0, 7); cx.stroke();
}
function gkPt(e) { const cv = document.getElementById('gkcv'); const r = cv.getBoundingClientRect(); const t = e.touches ? e.touches[0] || e.changedTouches[0] : e; return [(t.clientX - r.left) * GKD.dpr / GKD.k, (t.clientY - r.top) * GKD.dpr / GKD.k]; }
function gkHit(p) {
  const sd = GK[GK.side]; const tol = 26 * GKD.dpr / GKD.k;
  if (GK.view === 'corners') { let bi = -1, bd = tol * 1.3; GK.cq.forEach((c, i) => { const d = gkDistP(c, p); if (d < bd) { bd = d; bi = i; } }); return bi >= 0 ? bi : null; }
  let best = null, bd = tol;
  for (const [key, obj] of [['o', sd.outer], ['i', sd.inner]]) for (const s of ['l', 'r', 't', 'b']) { const d = Math.abs((s === 'l' || s === 'r' ? p[0] : p[1]) - obj[s]); const dd = d + (key === 'i' ? -0.01 : 0); if (dd < bd) { bd = dd; best = key + '.' + s; } }
  return best;
}
function gkSetLine(key, v) {
  const sd = GK[GK.side], o = sd.outer, i = sd.inner, s = key[2], W = sd.wd.width, H = sd.wd.height, g = 1;
  const obj = key[0] === 'o' ? o : i;
  if (key === 'o.l') v = Math.min(Math.max(v, 0), i.l - g); else if (key === 'o.r') v = Math.max(Math.min(v, W), i.r + g);
  else if (key === 'o.t') v = Math.min(Math.max(v, 0), i.t - g); else if (key === 'o.b') v = Math.max(Math.min(v, H), i.b + g);
  else if (key === 'i.l') v = Math.min(Math.max(v, o.l + g), i.r - 50); else if (key === 'i.r') v = Math.max(Math.min(v, o.r - g), i.l + 50);
  else if (key === 'i.t') v = Math.min(Math.max(v, o.t + g), i.b - 50); else v = Math.max(Math.min(v, o.b - g), i.t + 50);
  obj[s] = v; sd.confirmed = true; sd.adjusted = true;
}
function gkBind(el) {
  el.addEventListener('click', async e => {
    const b = e.target.closest('[data-gk]'); if (!b) return; e.stopPropagation(); const a = b.dataset.gk, v = b.dataset.gv;
    try {
      if (a === 'close') return gkClose();
      if (a === 'tips') { GK.view = 'tips'; return gkRender(); }
      if (a === 'tipsok') { LS.set('gkTipsSeen', 1); GK.view = 'main'; return gkRender(); }
      if (a === 'side') { GK.side = v; GK.sel = null; GK.view = 'main'; return gkRender(); }
      if (a === 'ans') { const [id, x] = v.split(':'); GK.ans[id] = GK.ans[id] === x ? undefined : x; GK.saved = false; return gkRender(); }
      if (a === 'confirm') { GK[GK.side].confirmed = true; GK.saved = false; return gkRender(); }
      if (a === 'unsel') { GK.sel = null; return gkRender(); }
      if (a === 'nudge') { const sd = GK[GK.side]; const obj = GK.sel[0] === 'o' ? sd.outer : sd.inner; gkSetLine(GK.sel, obj[GK.sel[2]] + parseFloat(v)); GK.saved = false; return gkRender(); }
      if (a === 'rot') { const sd = GK[GK.side]; sd.rot = ((sd.rot || 0) + 1) % 4; GK.sel = null; await gkRun(sd, sd.quad); return; }
      if (a === 'corners') { const sd = GK[GK.side]; GK.cq = sd.quad.map(p => p.slice()); GK.view = 'corners'; GK.sel = null; return gkRender(); }
      if (a === 'cornersok') { const sd = GK[GK.side]; sd.manual = true; GK.view = 'main'; await gkRun(sd, gkOrder(GK.cq)); return; }
      if (a === 'cornersauto') { const sd = GK[GK.side]; GK.view = 'main'; sd.rot = 0; await gkRun(sd, null); return; }
      if (a === 'zoom') { const [s, i] = v.split(':'); const sd = GK[s]; const [lab, x, y, w, h] = gkZoomBoxes(sd)[+i]; GK.zimg = gkCrop(sd, x, y, w, h, w > h ? 1000 : 400); GK.zlab = lab; GK.view = 'zoomimg'; GK.zprev = el.scrollTop; return gkRender(); }
      if (a === 'back') { GK.view = 'main'; gkRender(); el.scrollTop = GK.zprev || 0; return; }
      if (a === 'save') { if (GK.ref) return gkSave(GK.ref); GK.view = 'save'; GK.pq = ''; return gkRender(); }
      if (a === 'savepick') { const [cardId, setId, name] = JSON.parse(v); GK.ref = { cardId, setId, name }; return gkSave(GK.ref); }
      if (a === 'savecancel') { GK.view = 'main'; return gkRender(); }
    } catch (err) { console.warn(err); toast('Något gick fel – försök igen'); }
  });
  el.addEventListener('change', async e => {
    const f = e.target.classList.contains('gkfile') && e.target.files[0]; if (!f) return;
    const sd = { busy: true, rot: 0 }; GK[GK.side] = sd; GK.sel = null; GK.saved = false; gkRender();
    try { sd.src = await gkLoadImage(f); await gkRun(sd, null); } catch (err) { console.warn(err); GK[GK.side] = null; toast('Bilden kunde inte läsas – prova en annan'); gkRender(); }
  });
  el.addEventListener('input', e => { if (e.target.id === 'gkpq') { GK.pq = e.target.value; GK.focusQ = true; gkRender(); GK.focusQ = false; } });
  const down = e => {
    if (!e.target || e.target.id !== 'gkcv' || !GKD) return; const p = gkPt(e); const hit = gkHit(p);
    if (hit == null) return; e.preventDefault();
    GKD.drag = hit; GKD.pt = p; if (GK.view !== 'corners') { GK.sel = hit; const sd = GK[GK.side]; GKD.off = (hit[0] === 'o' ? sd.outer : sd.inner)[hit[2]] - (/\.[lr]$/.test(hit) ? p[0] : p[1]); } else { GKD.off = [GK.cq[hit][0] - p[0], GK.cq[hit][1] - p[1]]; }
    gkDraw();
  };
  const move = e => {
    if (!GKD || GKD.drag == null) return; e.preventDefault(); const p = gkPt(e); GKD.pt = p;
    if (GK.view === 'corners') { const sd = GK[GK.side]; GK.cq[GKD.drag] = [Math.min(Math.max(p[0] + GKD.off[0], 0), sd.src.width), Math.min(Math.max(p[1] + GKD.off[1], 0), sd.src.height)]; GKD.pt = GK.cq[GKD.drag]; }
    else { const vert = /\.[lr]$/.test(GKD.drag); gkSetLine(GKD.drag, (vert ? p[0] : p[1]) + GKD.off); const sd = GK[GK.side]; const val = (GKD.drag[0] === 'o' ? sd.outer : sd.inner)[GKD.drag[2]]; GKD.pt = vert ? [val, p[1]] : [p[0], val]; const n = document.getElementById('gknums'); if (n) n.innerHTML = gkCenterRows(sd, GK.side === 'front' ? 55 : 75); }
    gkDraw();
  };
  const up = () => { if (!GKD || GKD.drag == null) return; GKD.drag = null; GKD.pt = null; GK.saved = false; if (GK.view === 'corners') gkDraw(); else gkRender(); };
  el.addEventListener('touchstart', down, { passive: false }); el.addEventListener('touchmove', move, { passive: false }); el.addEventListener('touchend', up); el.addEventListener('touchcancel', up);
  el.addEventListener('mousedown', down); window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
  window.addEventListener('resize', () => { if (el.classList.contains('show')) gkDraw(); });
}
async function gkRun(sd, quad) {
  sd.busy = true; gkRender(); await new Promise(r => setTimeout(r, 30));
  try { gkProcess(sd, quad); } catch (err) { console.warn(err); toast('Kunde inte mäta bilden – fota igen'); }
  sd.busy = false; GK.saved = false; gkRender();
}

/* ---------- spara ---------- */
function gkRefLabel(ref) {
  if (ref.name) return ref.name; const set = S.sets[ref.setId]; const c = set && set.byId && set.byId.get(ref.cardId);
  return c ? `${c.name} · ${set.name} #${c.n}` : '';
}
function gkSaveView() {
  const seen = new Set(); const list = [];
  for (const it of [...S.items.values()].sort((a, b) => (b.added || 0) - (a.added || 0))) {
    const id = it.cardId || it.k; if (seen.has(id)) continue; seen.add(id);
    const sn = it.snap || {}; const name = (sn.name || it.name || 'Kort') + (sn.setName || it.setName ? ' · ' + (sn.setName || it.setName) : '') + (sn.n || it.n ? ' #' + (sn.n || it.n) : '');
    list.push({ cardId: id, setId: it.setId || 'custom', name, img: it.photoThumb || sn.img || '' });
  }
  const q = GK.pq.trim().toLowerCase(); const shown = list.filter(x => !q || x.name.toLowerCase().includes(q)).slice(0, 60);
  return `<h2>Spara på vilket kort?</h2><input id="gkpq" class="inp" type="search" placeholder="Sök i din samling…" value="${esc(GK.pq)}" autocomplete="off">
  <div class="card list gkpick" style="margin-top:10px">${shown.length ? shown.map(x => `<button class="gkpi" data-gk="savepick" data-gv="${esc(JSON.stringify([x.cardId, x.setId, x.name]))}">${x.img ? `<img src="${esc(x.img)}" alt="" onerror="this.remove()">` : '<i>🃏</i>'}<span>${esc(x.name)}</span></button>`).join('') : `<div class="muted">${list.length ? 'Inget kort matchar.' : 'Din samling är tom. Lägg till kortet i samlingen först (Skanna eller Set), eller öppna kortet och tryck “Gradering-koll” där.'}</div>`}</div>
  <button class="btn full" data-gk="savecancel">‹ Tillbaka</button>`;
}
async function gkSave(ref) {
  const vd = gkVerdict(); const thumb = s => { const sd = GK[s]; if (!sd || !sd.wd || sd.busy) return null; const c = document.createElement('canvas'); const w = sd.wd.width > sd.wd.height ? 280 : 200; c.width = w; c.height = Math.round(w * sd.wd.height / sd.wd.width); c.getContext('2d').drawImage(gkWarpCanvas(sd), 0, 0, c.width, c.height); return c.toDataURL('image/jpeg', 0.7); };
  const cen = s => { const c = vd.res[s]; return c ? { lr: c.lr.map(x => +x.toFixed(1)), tb: c.tb.map(x => +x.toFixed(1)) } : null; };
  const rec = { t: Date.now(), v: vd.v, cap: vd.cap, f: cen('front'), b: cen('back'), reasons: vd.reasons, missing: vd.missing.length, ans: Object.assign({}, GK.ans), tf: thumb('front'), tb: thumb('back') };
  S.gk = S.gk || {}; const arr = S.gk[ref.cardId] || []; arr.unshift(rec); S.gk[ref.cardId] = arr.slice(0, 10); await kvSet('gk', S.gk);
  GK.saved = true; GK.view = 'main'; toast('Gradering-koll sparad på kortet ✓'); gkRender();
}
function gkCardRow(cardId) {
  const r = (S.gk && S.gk[cardId] || [])[0];
  const sum = r ? `<div class="gkcard ${r.v}"><b>${r.v === 'green' ? '✅ Skicka till gradering' : r.v === 'red' ? '⛔ Skicka inte' : '⏳ Inte klar'}</b><span>${r.f ? 'Fram ' + gkFmt(r.f.lr[0]) + '/' + gkFmt(r.f.lr[1]) + ' · ' + gkFmt(r.f.tb[0]) + '/' + gkFmt(r.f.tb[1]) : ''}${r.b ? ' · Bak ' + gkFmt(r.b.lr[0]) + '/' + gkFmt(r.b.lr[1]) + ' · ' + gkFmt(r.b.tb[0]) + '/' + gkFmt(r.b.tb[1]) : ''}${r.cap ? ' · max PSA ' + r.cap + ' (centrering)' : ''} · ${new Date(r.t).toLocaleDateString('sv-SE')}</span></div>` : '';
  return `<div class="sec">Gradering-koll</div>${sum}<button class="btn full" data-gkopen="1">🔍 ${r ? 'Ny gradering-koll' : 'Gradering-koll – kolla innan PSA'}</button>`;
}
document.addEventListener('click', e => {
  const b = e.target.closest('[data-gkopen]'); if (!b) return; e.stopPropagation();
  const ref = b.dataset.gkopen === '1' && S.sheet && S.sheet.cardId ? { cardId: S.sheet.cardId, setId: S.sheet.setId } : null; gkOpen(ref);
}, true);
