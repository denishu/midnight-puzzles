// Semantle map (Pimantle-style galaxy).
//
// The server sends every word's position as a shuffled list of unit-disc
// (x, y) points with no words attached (/game/map), and each guess's own
// position (x, y on /game/guess and /game/state). Distance from the centre is
// rank on a log scale; the answer sits at the centre.
//
// Drawing: the ~120k background dots are rasterised into an ImageData buffer
// each frame (fast enough to redraw during pan/zoom); guesses, the centre glow
// and labels are drawn on top with the 2D canvas API.

const INT16_SCALE = 32767;
const LABEL_BEST = 10;      // always label the player's 10 best guesses
const MIN_ZOOM = 1;         // whole disc visible
const DEFAULT_ZOOM = 1.3;   // starting view (and recentre): slightly in, the far rim is mostly misses
const MAX_ZOOM = 40;
const HIT_RADIUS = 12;      // CSS px for hovering/tapping a guess dot

// Suite palette (web/shared/tokens.css).
const BG = 'hsl(250, 45%, 10%)';
const FG = 'hsl(260, 20%, 95%)';
const MUTED = 'hsl(250, 20%, 70%)';
const DOT_RGB = [168, 163, 194];     // --muted as RGB
const GLOW = '168, 85, 247';         // purple glow, rgb triplet

// Same colours as the guess list's temperature tiers.
const TEMP_COLOR = {
  correct: '#34d399',
  hot: '#ef4444',
  warm: '#f59e0b',
  ranked: '#a855f7',
  tepid: '#60a5fa',
  cold: 'hsl(250, 15%, 45%)',
};

/**
 * @param {HTMLElement} container  element the canvas fills
 * @param {{ tempOf: (g) => string, rankText: (g) => string|null }} opts
 *   tempOf: tier name for a guess (shared with the list); rankText: the label
 *   suffix for a guess (e.g. "#12"), or null for none.
 */
export function createMap(container, opts) {
  const canvas = document.createElement('canvas');
  canvas.className = 'map-canvas';
  container.appendChild(canvas);
  const ctx = canvas.getContext('2d');
  const layer = document.createElement('canvas');   // background dots
  const layerCtx = layer.getContext('2d');
  const font = getComputedStyle(document.body).fontFamily;

  let dots = null;          // Float32Array [x0, y0, x1, y1, ...] in unit coords
  let guesses = [];
  let highlight = null;     // word hovered in the list or tapped on the map
  let hoverWord = null;     // word under the mouse on the map
  let answer = null;        // target word once solved
  let W = 0, H = 0, dpr = 1;
  let zoom = DEFAULT_ZOOM, vx = 0, vy = 0;   // view: zoom and the unit-disc point at the canvas centre
  let frame = 0;

  // --- geometry ---
  // insetR: device px on the right covered by an overlay panel (CSS
  // --map-inset-right). The disc is centred and sized in the uncovered part.
  let insetR = 0;
  const midX = () => (W - insetR) / 2;
  const radius = () => (Math.min(W - insetR, H) / 2) * 0.92;
  const toScreen = (x, y) => [midX() + (x - vx) * radius() * zoom, H / 2 + (y - vy) * radius() * zoom];
  const toUnit = (sx, sy) => [vx + (sx - midX()) / (radius() * zoom), vy + (sy - H / 2) / (radius() * zoom)];

  function clampView() {
    zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
    const d = Math.hypot(vx, vy);
    if (d > 1) { vx /= d; vy /= d; }
  }

  function zoomAt(sx, sy, factor) {
    const [ux, uy] = toUnit(sx, sy);
    zoom *= factor;
    clampView();
    // Keep the point under the cursor fixed.
    vx = ux - (sx - midX()) / (radius() * zoom);
    vy = uy - (sy - H / 2) / (radius() * zoom);
    clampView();
    redraw();
  }

  // --- drawing ---
  function redraw() {
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; draw(); });
  }

  function drawDots() {
    if (layer.width !== W || layer.height !== H) { layer.width = W; layer.height = H; }
    if (!dots || !W || !H) { layerCtx.clearRect(0, 0, W, H); return; }
    const img = layerCtx.createImageData(W, H);
    const px = img.data;
    // Dots grow a little when zoomed in so the arms stay readable.
    const size = Math.max(1, Math.round(dpr * 1.6 * Math.min(2, 1 + (zoom - 1) * 0.12)));
    const half = size >> 1;
    const R = radius() * zoom, cx = midX() - vx * R, cy = H / 2 - vy * R;
    // Same number of dots in a smaller disc means more overlap, so scale the
    // opacity by screen density (tuned on a 550 px radius disc with 2.2 px dots).
    const cssR = R / dpr, cssDot = size / dpr;
    const density = Math.min(1, Math.max(0.08, ((cssR / 550) ** 2) * ((2.2 / cssDot) ** 2)));
    for (let i = 0; i < dots.length; i += 2) {
      const x = dots[i], y = dots[i + 1];
      const sx = Math.round(cx + x * R) - half, sy = Math.round(cy + y * R) - half;
      if (sx < 0 || sy < 0 || sx + size > W || sy + size > H) continue;
      // Fainter with distance from the answer (0.6 at the centre, 0.26 at the edge).
      const a = Math.round(255 * density * (0.6 - 0.34 * Math.min(1, Math.hypot(x, y))));
      for (let dy = 0; dy < size; dy++) {
        let o = ((sy + dy) * W + sx) * 4 + 3;
        for (let dx = 0; dx < size; dx++, o += 4) {
          // Accumulate coverage so overlapping dots brighten like the preview.
          px[o] = px[o] + ((a * (255 - px[o])) >> 8);
        }
      }
    }
    for (let o = 0; o < px.length; o += 4) { px[o] = DOT_RGB[0]; px[o + 1] = DOT_RGB[1]; px[o + 2] = DOT_RGB[2]; }
    layerCtx.putImageData(img, 0, 0);
  }

  function draw() {
    if (!W || !H) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = BG;
    ctx.fillRect(0, 0, W, H);

    // Soft purple haze around the answer, like the landing page hero.
    const [ax, ay] = toScreen(0, 0);
    const R = radius() * zoom;
    const haze = ctx.createRadialGradient(ax, ay, 0, ax, ay, R * 0.75);
    haze.addColorStop(0, `rgba(${GLOW}, 0.16)`);
    haze.addColorStop(1, `rgba(${GLOW}, 0)`);
    ctx.fillStyle = haze;
    ctx.fillRect(0, 0, W, H);

    drawDots();
    ctx.drawImage(layer, 0, 0);

    // The answer: purple glow plus a white dot (green once solved).
    ctx.save();
    ctx.shadowColor = `rgba(${GLOW}, 0.9)`;
    ctx.shadowBlur = 18 * dpr;
    ctx.fillStyle = answer ? TEMP_COLOR.correct : FG;
    ctx.beginPath(); ctx.arc(ax, ay, 6 * dpr, 0, Math.PI * 2); ctx.fill();
    ctx.restore();

    const placed = guesses.filter(g => g.x != null && g.y != null && g.mapRank !== 0);
    for (const g of placed) {
      const [sx, sy] = toScreen(g.x, g.y);
      const col = TEMP_COLOR[opts.tempOf(g)] || TEMP_COLOR.cold;
      ctx.save();
      ctx.shadowColor = col;
      ctx.shadowBlur = 10 * dpr;
      ctx.fillStyle = col;
      ctx.beginPath(); ctx.arc(sx, sy, 4.5 * dpr, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
      ctx.lineWidth = 1 * dpr;
      ctx.strokeStyle = BG;
      ctx.stroke();
    }

    // Ring the latest guess and the highlighted one.
    const latest = guesses.length ? guesses[guesses.length - 1].word : null;
    const focus = hoverWord || highlight;
    for (const word of new Set([latest, focus])) {
      const g = placed.find(p => p.word === word);
      if (!g) continue;
      const [sx, sy] = toScreen(g.x, g.y);
      ctx.lineWidth = 1.5 * dpr;
      ctx.strokeStyle = FG;
      ctx.beginPath(); ctx.arc(sx, sy, 8 * dpr, 0, Math.PI * 2); ctx.stroke();
    }

    drawLabels(placed, focus, ax, ay);
  }

  function drawLabels(placed, focus, ax, ay) {
    ctx.font = `600 ${12 * dpr}px ${font}`;
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    const best = [...placed].sort((a, b) => a.mapRank - b.mapRank).slice(0, LABEL_BEST);
    // The focused word first so it always gets the best spot.
    const order = [];
    const f = placed.find(p => p.word === focus);
    if (f) order.push(f);
    for (const g of best) if (g !== f) order.push(g);

    const boxes = [];
    const hits = b => boxes.some(p => b.x < p.x + p.w && b.x + b.w > p.x && b.y < p.y + p.h && b.y + b.h > p.y);
    const label = (word, suffix, sx, sy, color) => {
      const wWord = ctx.measureText(word).width;
      const wSuffix = suffix ? ctx.measureText(' ' + suffix).width : 0;
      const tw = wWord + wSuffix, th = 16 * dpr, gap = 10 * dpr;
      // Right, left, above, below, then the diagonals, until it doesn't overlap.
      const offsets = [[gap, 0], [-gap - tw, 0], [-tw / 2, -th - 2 * dpr], [-tw / 2, th + 2 * dpr],
        [gap, -th], [gap, th], [-gap - tw, -th], [-gap - tw, th]];
      let box = null;
      for (const [dx, dy] of offsets) {
        const b = { x: sx + dx, y: sy + dy - th / 2, w: tw, h: th };
        if (!hits(b)) { box = b; break; }
      }
      if (!box) box = { x: sx + gap, y: sy - th / 2, w: tw, h: th };
      boxes.push(box);
      const ty = box.y + th / 2;
      ctx.lineWidth = 3 * dpr;
      ctx.strokeStyle = BG;
      ctx.strokeText(word, box.x, ty);
      ctx.fillStyle = color;
      ctx.fillText(word, box.x, ty);
      if (suffix) {
        ctx.strokeText(' ' + suffix, box.x + wWord, ty);
        ctx.fillStyle = MUTED;
        ctx.fillText(' ' + suffix, box.x + wWord, ty);
      }
    };

    if (answer) label(answer, null, ax, ay, TEMP_COLOR.correct);
    for (const g of order) {
      const [sx, sy] = toScreen(g.x, g.y);
      label(g.word, opts.rankText(g), sx, sy, FG);
    }
  }

  // --- hit testing ---
  function guessAt(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    const sx = (clientX - rect.left) * dpr, sy = (clientY - rect.top) * dpr;
    let best = null, bestD = HIT_RADIUS * dpr;
    for (const g of guesses) {
      if (g.x == null || g.y == null) continue;
      const [gx, gy] = toScreen(g.x, g.y);
      const d = Math.hypot(gx - sx, gy - sy);
      if (d <= bestD) { best = g.word; bestD = d; }
    }
    return best;
  }

  // --- input: drag to pan, wheel/pinch to zoom, tap a dot to label it ---
  const pointers = new Map();
  let moved = false;
  let pinch = null;

  canvas.addEventListener('pointerdown', e => {
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    moved = false;
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
    }
  });

  canvas.addEventListener('pointermove', e => {
    const p = pointers.get(e.pointerId);
    if (!p) {
      // Plain mouse hover: label the guess under the cursor.
      if (e.pointerType === 'mouse') {
        const w = guessAt(e.clientX, e.clientY);
        if (w !== hoverWord) { hoverWord = w; canvas.style.cursor = w ? 'pointer' : 'grab'; redraw(); }
      }
      return;
    }
    const rect = canvas.getBoundingClientRect();
    if (pointers.size === 1) {
      const dx = e.clientX - p.x, dy = e.clientY - p.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) moved = true;
      vx -= (dx * dpr) / (radius() * zoom);
      vy -= (dy * dpr) / (radius() * zoom);
      clampView();
      redraw();
    }
    p.x = e.clientX; p.y = e.clientY;
    if (pointers.size === 2 && pinch) {
      moved = true;
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      // Pan by the midpoint's movement, then zoom about the midpoint.
      vx -= ((mx - pinch.mx) * dpr) / (radius() * zoom);
      vy -= ((my - pinch.my) * dpr) / (radius() * zoom);
      zoomAt((mx - rect.left) * dpr, (my - rect.top) * dpr, d / pinch.d);
      pinch = { d, mx, my };
    }
  });

  const endPointer = e => {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = null;
    if (!moved && pointers.size === 0 && e.type === 'pointerup') {
      // Tap/click: toggle the label of the guess under the pointer.
      const w = guessAt(e.clientX, e.clientY);
      highlight = w && w !== highlight ? w : null;
      redraw();
    }
  };
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);
  canvas.addEventListener('pointerleave', () => { if (hoverWord) { hoverWord = null; redraw(); } });

  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    zoomAt((e.clientX - rect.left) * dpr, (e.clientY - rect.top) * dpr, Math.exp(-e.deltaY * 0.0015));
  }, { passive: false });

  // --- sizing ---
  new ResizeObserver(() => {
    dpr = window.devicePixelRatio || 1;
    W = Math.max(1, Math.round(container.clientWidth * dpr));
    H = Math.max(1, Math.round(container.clientHeight * dpr));
    const inset = parseFloat(getComputedStyle(container).getPropertyValue('--map-inset-right')) || 0;
    insetR = Math.min(W - 1, Math.round(inset * dpr));
    canvas.width = W; canvas.height = H;
    draw();
  }).observe(container);

  return {
    /** @param {ArrayBuffer} buf Int16 little-endian (x, y) pairs from /game/map. */
    setDots(buf) {
      const view = new DataView(buf);
      const n = buf.byteLength / 2;
      dots = new Float32Array(n);
      for (let i = 0; i < n; i++) dots[i] = view.getInt16(i * 2, true) / INT16_SCALE;
      redraw();
    },
    setGuesses(list) { guesses = list; redraw(); },
    setHighlight(word) { if (word !== highlight) { highlight = word; redraw(); } },
    setAnswer(word) { answer = word; redraw(); },
    recenter() { zoom = DEFAULT_ZOOM; vx = 0; vy = 0; redraw(); },
  };
}
