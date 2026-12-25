// Full-screen Freeze, Hammer-Crack, Auto-Thaw & Shatter Logout Engine
// Zero DOM/CPU footprint until triggered by double-tapping the chat topbar title.

const DOUBLE_TAP_MS = 380;
const DOUBLE_TAP_DIST = 34;
const FREEZE_DURATION = 1.05; // Seconds for frost to creep from edges to center
const THAW_IDLE_MS = 3800;    // Inactivity window before ice automatically thaws
const THAW_DURATION = 1.1;    // Seconds to melt back to chat
const SHATTER_DURATION = 0.86;
const MAX_HITS = 6;
const HIT_COOLDOWN_MS = 85;

function vibe(pattern) {
  if (typeof navigator.vibrate === "function") {
    try { navigator.vibrate(pattern); } catch (_) {}
  }
}

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

function easeOutCubic(t) {
  return 1 - Math.pow(1 - t, 3);
}

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

// Draws a delicate crystalline frost branch (rime fern) from an edge/corner inward
function drawFrostFern(ctx, x, y, angle, length, depth, alpha) {
  if (depth <= 0 || length < 5) return;
  const ex = x + Math.cos(angle) * length;
  const ey = y + Math.sin(angle) * length;

  ctx.strokeStyle = `rgba(214, 242, 255, ${alpha.toFixed(3)})`;
  ctx.lineWidth = Math.max(0.45, depth * 0.42);
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(ex, ey);
  ctx.stroke();

  const branches = depth >= 3 ? 3 : 2;
  for (let i = 1; i <= branches; i++) {
    const t = i / (branches + 0.45);
    const bx = x + (ex - x) * t;
    const by = y + (ey - y) * t;
    const subLen = length * (0.54 - t * 0.16);
    const spread = 0.52 + (depth === 1 ? 0.12 : 0);
    drawFrostFern(ctx, bx, by, angle - spread, subLen, depth - 1, alpha * 0.8);
    drawFrostFern(ctx, bx, by, angle + spread, subLen, depth - 1, alpha * 0.8);
  }
}

// Pre-renders the high-detail static frosted glass sheet once per trigger
function buildFrostTexture(w, h, dpr) {
  const off = document.createElement("canvas");
  off.width = Math.round(w * dpr);
  off.height = Math.round(h * dpr);
  const ctx = off.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  // 1. Base translucent glacial glaze
  const baseGrad = ctx.createLinearGradient(0, 0, w, h);
  baseGrad.addColorStop(0, "rgba(138, 208, 246, 0.34)");
  baseGrad.addColorStop(0.5, "rgba(44, 118, 174, 0.24)");
  baseGrad.addColorStop(1, "rgba(116, 198, 242, 0.34)");
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, w, h);

  // 2. Dense frost thickening around all four edges & corners
  const cx = w * 0.5;
  const cy = h * 0.5;
  const outerR = Math.hypot(cx, cy);
  const rimGrad = ctx.createRadialGradient(cx, cy, outerR * 0.18, cx, cy, outerR * 1.02);
  rimGrad.addColorStop(0, "rgba(180, 230, 255, 0.04)");
  rimGrad.addColorStop(0.58, "rgba(104, 188, 238, 0.20)");
  rimGrad.addColorStop(0.86, "rgba(164, 224, 255, 0.44)");
  rimGrad.addColorStop(1, "rgba(218, 244, 255, 0.62)");
  ctx.fillStyle = rimGrad;
  ctx.fillRect(0, 0, w, h);

  // 3. Subtle diagonal specular sheet reflections (glassy ice feel)
  const sheen = ctx.createLinearGradient(w * 0.1, 0, w * 0.85, h);
  sheen.addColorStop(0, "rgba(255, 255, 255, 0)");
  sheen.addColorStop(0.32, "rgba(220, 246, 255, 0.13)");
  sheen.addColorStop(0.42, "rgba(255, 255, 255, 0.03)");
  sheen.addColorStop(0.66, "rgba(195, 238, 255, 0.10)");
  sheen.addColorStop(1, "rgba(255, 255, 255, 0)");
  ctx.fillStyle = sheen;
  ctx.fillRect(0, 0, w, h);

  // 4. Delicate rime frost ferns growing inward from corners and edges
  ctx.lineCap = "round";
  const minDim = Math.min(w, h);
  const cornerLen = clamp(minDim * 0.3, 90, 175);
  const corners = [
    { x: 0, y: 0, baseA: Math.PI * 0.25 },
    { x: w, y: 0, baseA: Math.PI * 0.75 },
    { x: w, y: h, baseA: -Math.PI * 0.75 },
    { x: 0, y: h, baseA: -Math.PI * 0.25 }
  ];
  for (const c of corners) {
    drawFrostFern(ctx, c.x, c.y, c.baseA, cornerLen, 3, 0.38);
    drawFrostFern(ctx, c.x, c.y, c.baseA - 0.34, cornerLen * 0.76, 3, 0.28);
    drawFrostFern(ctx, c.x, c.y, c.baseA + 0.34, cornerLen * 0.76, 3, 0.28);
  }

  // Smaller edge frost tufts along top, bottom, left, and right
  const edgeLen = clamp(minDim * 0.13, 38, 72);
  for (let i = 1; i <= 3; i++) {
    const px = (w * i) / 4 + (Math.random() - 0.5) * 32;
    drawFrostFern(ctx, px, 0, Math.PI * 0.5 + (Math.random() - 0.5) * 0.35, edgeLen, 2, 0.24);
    drawFrostFern(ctx, px, h, -Math.PI * 0.5 + (Math.random() - 0.5) * 0.35, edgeLen, 2, 0.24);
  }
  for (let i = 1; i <= 3; i++) {
    const py = (h * i) / 4 + (Math.random() - 0.5) * 32;
    drawFrostFern(ctx, 0, py, (Math.random() - 0.5) * 0.35, edgeLen, 2, 0.24);
    drawFrostFern(ctx, w, py, Math.PI + (Math.random() - 0.5) * 0.35, edgeLen, 2, 0.24);
  }

  // 5. Micro frost grain & crystalline specks
  const speckCount = Math.min(180, Math.round((w * h) / 4200));
  for (let i = 0; i < speckCount; i++) {
    const sx = Math.random() * w;
    const sy = Math.random() * h;
    const r = 0.6 + Math.random() * 1.4;
    ctx.fillStyle = `rgba(224, 246, 255, ${(0.12 + Math.random() * 0.26).toFixed(2)})`;
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // Crisp frosted inner border
  ctx.strokeStyle = "rgba(196, 236, 255, 0.42)";
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, w - 2, h - 2);

  return off;
}

// Builds a jagged crystalline polygon for the shrinking/expanding freeze opening
function buildHoleProfile(count = 48) {
  const pts = [];
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2;
    const crystalWave =
      Math.sin(a * 6 + 0.4) * 0.08 +
      Math.cos(a * 11 - 0.8) * 0.055 +
      (Math.random() - 0.5) * 0.095;
    pts.push({ a, jitter: 1 + crystalWave });
  }
  return pts;
}

// Generates a realistic fracture web centered at the hammer tap point (x, y)
function createFractureCluster(x, y, hitNum, w, h) {
  const minDim = Math.min(w, h);
  const maxDim = Math.max(w, h);
  const numRays = Math.min(11, 5 + hitNum + Math.floor(Math.random() * 2));
  const baseReach = minDim * (0.24 + hitNum * 0.13) + (hitNum >= 4 ? maxDim * 0.24 : 0);

  const rays = [];
  const branches = [];
  const rings = [];
  const facets = [];

  const angleStart = Math.random() * Math.PI * 2;

  for (let i = 0; i < numRays; i++) {
    const a0 = angleStart + (i / numRays) * Math.PI * 2 + (Math.random() - 0.5) * (Math.PI / numRays) * 0.68;
    const reach = baseReach * (0.68 + Math.random() * 0.56);
    const pts = [{ x, y }];
    let cx = x;
    let cy = y;
    let curA = a0;
    let traveled = 0;

    while (traveled < reach) {
      const seg = 16 + Math.random() * 24;
      curA += (Math.random() - 0.5) * 0.34;
      cx += Math.cos(curA) * seg;
      cy += Math.sin(curA) * seg;
      traveled += seg;
      pts.push({ x: cx, y: cy });

      // Fork fine crystalline branches off main fracture arms
      if (traveled > 24 && Math.random() < 0.36 + hitNum * 0.04) {
        const bPts = [{ x: cx, y: cy }];
        let bx = cx;
        let by = cy;
        let ba = curA + (Math.random() > 0.5 ? 1 : -1) * (0.42 + Math.random() * 0.52);
        const bSteps = 2 + Math.floor(Math.random() * 3);
        for (let s = 0; s < bSteps; s++) {
          const bSeg = 12 + Math.random() * 18;
          ba += (Math.random() - 0.5) * 0.32;
          bx += Math.cos(ba) * bSeg;
          by += Math.sin(ba) * bSeg;
          bPts.push({ x: bx, y: by });
        }
        branches.push(bPts);
      }

      if (cx < -30 || cx > w + 30 || cy < -30 || cy > h + 30) break;
    }

    rays.push({ angle: a0, pts });
  }

  // Concentric spiderweb stress arcs connecting neighboring rays near the impact
  const ringSteps = hitNum >= 3 ? [1, 2, 3] : [1, 2];
  for (const stepIdx of ringSteps) {
    for (let i = 0; i < rays.length; i++) {
      if (Math.random() > 0.72) continue;
      const aRay = rays[i].pts;
      const bRay = rays[(i + 1) % rays.length].pts;
      const p1 = aRay[Math.min(stepIdx, aRay.length - 1)];
      const p2 = bRay[Math.min(stepIdx, bRay.length - 1)];
      if (!p1 || !p2) continue;
      const mx = (p1.x + p2.x) * 0.5 + (Math.random() - 0.5) * 5;
      const my = (p1.y + p2.y) * 0.5 + (Math.random() - 0.5) * 5;
      rings.push([p1, { x: mx, y: my }, p2]);
    }
  }

  // Translucent faceted shards around the impact core for 3D refracted glass depth
  for (let i = 0; i < rays.length; i++) {
    if (Math.random() > 0.52) continue;
    const p1 = rays[i].pts[1];
    const p2 = rays[(i + 1) % rays.length].pts[1];
    if (!p1 || !p2) continue;
    facets.push({
      pts: [{ x, y }, p1, p2],
      bright: Math.random() > 0.42
    });
  }

  return {
    x,
    y,
    hitNum,
    createdAt: performance.now(),
    rays,
    branches,
    rings,
    facets
  };
}

// Splits the viewport into sharp irregular polygonal ice shards for the final shatter
function buildShatterChunks(hitX, hitY, w, h) {
  const cols = w > h ? 7 : 5;
  const rows = w > h ? 5 : 7;
  const cw = w / cols;
  const ch = h / rows;

  const grid = [];
  for (let r = 0; r <= rows; r++) {
    const row = [];
    for (let c = 0; c <= cols; c++) {
      const gx = c === 0 ? -4 : c === cols ? w + 4 : c * cw + (Math.random() - 0.5) * cw * 0.56;
      const gy = r === 0 ? -4 : r === rows ? h + 4 : r * ch + (Math.random() - 0.5) * ch * 0.56;
      row.push({ x: gx, y: gy });
    }
    grid.push(row);
  }

  const chunks = [];
  const pushTri = (p1, p2, p3) => {
    const cx = (p1.x + p2.x + p3.x) / 3;
    const cy = (p1.y + p2.y + p3.y) / 3;
    const dx = cx - hitX;
    const dy = cy - hitY;
    const dist = Math.hypot(dx, dy) || 1;
    const blast = Math.max(120, 620 - dist * 0.65);

    chunks.push({
      cx,
      cy,
      pts: [
        { x: p1.x - cx, y: p1.y - cy },
        { x: p2.x - cx, y: p2.y - cy },
        { x: p3.x - cx, y: p3.y - cy }
      ],
      vx: (dx / dist) * blast * (0.45 + Math.random() * 0.55) + (Math.random() - 0.5) * 140,
      vy: (dy / dist) * blast * 0.35 - (120 + Math.random() * 220),
      rot: 0,
      omega: (Math.random() - 0.5) * 9.5,
      tint: 0.24 + Math.random() * 0.22,
      specular: Math.random() > 0.45
    });
  };

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const tl = grid[r][c];
      const tr = grid[r][c + 1];
      const bl = grid[r + 1][c];
      const br = grid[r + 1][c + 1];
      if ((r + c) % 2 === 0) {
        pushTri(tl, tr, br);
        pushTri(tl, br, bl);
      } else {
        pushTri(tl, tr, bl);
        pushTri(tr, br, bl);
      }
    }
  }

  return chunks;
}

function drawPolyline(ctx, pts, progress = 1) {
  if (pts.length < 2) return;
  const maxSeg = Math.max(1, Math.ceil((pts.length - 1) * progress));
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i <= maxSeg && i < pts.length; i++) {
    ctx.lineTo(pts[i].x, pts[i].y);
  }
  ctx.stroke();
}

export function initLogoutIce({ triggerEl, onBeforeShatter, onLogoutComplete }) {
  if (!triggerEl) return;

  let active = false;
  let lastTapTime = 0;
  let lastTapX = 0;
  let lastTapY = 0;

  let overlayEl = null;
  let darknessEl = null;
  let canvasEl = null;
  let ctx = null;
  let frostCanvas = null;

  let w = 0;
  let h = 0;
  let dpr = 1;
  let rafId = null;
  let lastTs = 0;

  // State machine: "freezing" | "frozen" | "thawing" | "shattering"
  let phase = "freezing";
  let phaseTime = 0;
  let freezeT = 0;
  let hits = 0;
  let lastHitAt = 0;
  let frozenReadyAt = 0;
  let shakeAmp = 0;
  let logoutPrepPromise = null;
  let logoutFinished = false;

  let holeProfile = [];
  let fractures = [];
  let sparks = [];
  let droplets = [];
  let shatterChunks = [];

  const mountOverlay = () => {
    overlayEl = document.createElement("div");
    overlayEl.className = "logout-ice-overlay";
    overlayEl.setAttribute("aria-label", "Screen frozen — tap repeatedly to break ice and log out");

    darknessEl = document.createElement("div");
    darknessEl.className = "logout-ice-darkness";

    canvasEl = document.createElement("canvas");
    canvasEl.className = "logout-ice-canvas";

    overlayEl.appendChild(darknessEl);
    overlayEl.appendChild(canvasEl);
    document.body.appendChild(overlayEl);

    resizeCanvas();
  };

  const resizeCanvas = () => {
    if (!canvasEl) return;
    const vv = window.visualViewport;
    w = vv ? vv.width : window.innerWidth;
    h = vv ? vv.height : window.innerHeight;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvasEl.width = Math.round(w * dpr);
    canvasEl.height = Math.round(h * dpr);
    ctx = canvasEl.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    frostCanvas = buildFrostTexture(w, h, dpr);
  };

  const spawnHitParticles = (x, y, count) => {
    for (let i = 0; i < count; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 70 + Math.random() * 290;
      const isMist = i % 3 === 0;
      sparks.push({
        isMist,
        x: x + (Math.random() - 0.5) * 14,
        y: y + (Math.random() - 0.5) * 14,
        vx: Math.cos(ang) * spd * (isMist ? 0.45 : 1),
        vy: Math.sin(ang) * spd * (isMist ? 0.45 : 1) - (isMist ? 25 : 95),
        size: isMist ? 10 + Math.random() * 14 : 4 + Math.random() * 7.5,
        rot: Math.random() * Math.PI * 2,
        omega: (Math.random() - 0.5) * 15,
        life: 0,
        maxLife: isMist ? 0.34 + Math.random() * 0.18 : 0.48 + Math.random() * 0.34
      });
    }
  };

  const spawnMeltDroplets = () => {
    droplets = [];
    for (let i = 0; i < 18; i++) {
      droplets.push({
        x: Math.random() * w,
        y: Math.random() * h * 0.72,
        vy: 55 + Math.random() * 115,
        r: 1.8 + Math.random() * 2.4,
        alpha: 0.35 + Math.random() * 0.35
      });
    }
  };

  const cleanup = () => {
    active = false;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    window.removeEventListener("resize", resizeCanvas);
    if (window.visualViewport) {
      window.visualViewport.removeEventListener("resize", resizeCanvas);
    }
    document.removeEventListener("keydown", onKeyDown);

    if (frostCanvas) {
      frostCanvas.width = 0;
      frostCanvas.height = 0;
      frostCanvas = null;
    }
    if (overlayEl) {
      overlayEl.remove();
      overlayEl = null;
      darknessEl = null;
      canvasEl = null;
      ctx = null;
    }
    fractures = [];
    sparks = [];
    droplets = [];
    shatterChunks = [];
  };

  const beginThaw = () => {
    if (phase === "thawing" || phase === "shattering") return;
    phase = "thawing";
    phaseTime = 0;
    spawnMeltDroplets();
  };

  const triggerShatter = (hitX, hitY) => {
    phase = "shattering";
    phaseTime = 0;
    shakeAmp = 12;
    vibe([26, 16, 44]);

    shatterChunks = buildShatterChunks(hitX, hitY, w, h);
    spawnHitParticles(hitX, hitY, 30);

    // Drop frost blur and reveal the dark pull-chain backdrop behind falling ice
    if (overlayEl) overlayEl.style.backdropFilter = "blur(0px)";
    if (overlayEl) overlayEl.style.webkitBackdropFilter = "blur(0px)";
    if (darknessEl) darknessEl.classList.add("visible");

    // Mark offline & clear session in parallel while ice chunks tumble off-screen
    logoutPrepPromise = Promise.resolve(onBeforeShatter ? onBeforeShatter() : null).catch(() => {});
  };

  const handleHammerHit = (e) => {
    if (!active || phase === "shattering" || phase === "thawing") return;
    if (e.pointerType === "mouse" && e.button !== 0) return;

    // Allow hits once frost has covered most of the screen
    if (phase === "freezing" && freezeT < 0.72) return;

    const now = performance.now();
    if (now - lastHitAt < HIT_COOLDOWN_MS) return;

    e.preventDefault();
    lastHitAt = now;

    if (phase === "freezing") {
      phase = "frozen";
      freezeT = 1;
      frozenReadyAt = now;
    }

    hits += 1;
    const x = clamp(e.clientX, 16, w - 16);
    const y = clamp(e.clientY, 16, h - 16);

    if (hits >= MAX_HITS) {
      triggerShatter(x, y);
      return;
    }

    shakeAmp = 4 + hits * 1.45;
    vibe(14 + hits * 3);
    fractures.push(createFractureCluster(x, y, hits, w, h));
    spawnHitParticles(x, y, 12 + hits * 2);
  };

  const onKeyDown = (e) => {
    if (e.key === "Escape" && active && phase !== "shattering") {
      beginThaw();
    }
  };

  const traceJaggedHole = (scale) => {
    const cx = w * 0.5;
    const cy = h * 0.5;
    const maxR = Math.hypot(cx, cy) * 1.18;
    const baseR = maxR * scale;
    for (let i = 0; i < holeProfile.length; i++) {
      const p = holeProfile[i];
      const r = baseR * p.jitter;
      const px = cx + Math.cos(p.a) * r;
      const py = cy + Math.sin(p.a) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
  };

  const renderFractures = (now, masterAlpha) => {
    if (masterAlpha <= 0.01 || fractures.length === 0) return;
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    for (const f of fractures) {
      const age = now - f.createdAt;
      const grow = clamp(age / 78, 0.15, 1);

      // Brief impact flash ring right at the tap spot
      if (age < 220) {
        const fp = age / 220;
        const r = 10 + fp * 48;
        ctx.strokeStyle = `rgba(225, 248, 255, ${((1 - fp) * 0.7 * masterAlpha).toFixed(3)})`;
        ctx.lineWidth = 2.2 * (1 - fp * 0.5);
        ctx.beginPath();
        ctx.arc(f.x, f.y, r, 0, Math.PI * 2);
        ctx.stroke();
      }

      // 1. Translucent refracted glass facets around impact core
      for (const fac of f.facets) {
        ctx.fillStyle = fac.bright
          ? `rgba(218, 246, 255, ${(0.14 * masterAlpha).toFixed(3)})`
          : `rgba(8, 36, 66, ${(0.16 * masterAlpha).toFixed(3)})`;
        ctx.beginPath();
        ctx.moveTo(fac.pts[0].x, fac.pts[0].y);
        ctx.lineTo(fac.pts[1].x, fac.pts[1].y);
        ctx.lineTo(fac.pts[2].x, fac.pts[2].y);
        ctx.closePath();
        ctx.fill();
      }

      // 2. Deep ice-edge shadow offset (gives thickness & crispness)
      ctx.save();
      ctx.translate(1.2, 1.45);
      ctx.strokeStyle = `rgba(4, 22, 42, ${(0.62 * masterAlpha).toFixed(3)})`;
      ctx.lineWidth = 2.1;
      for (const ray of f.rays) drawPolyline(ctx, ray.pts, grow);
      ctx.lineWidth = 1.25;
      for (const ring of f.rings) drawPolyline(ctx, ring, grow);
      ctx.restore();

      // 3. Main sharp bright crystalline cracks
      ctx.strokeStyle = `rgba(208, 242, 255, ${(0.92 * masterAlpha).toFixed(3)})`;
      ctx.lineWidth = 1.35;
      for (const ray of f.rays) drawPolyline(ctx, ray.pts, grow);

      // 4. Concentric spiderweb rings & forked sub-fissures
      ctx.strokeStyle = `rgba(176, 232, 255, ${(0.72 * masterAlpha).toFixed(3)})`;
      ctx.lineWidth = 0.9;
      for (const ring of f.rings) drawPolyline(ctx, ring, grow);
      for (const br of f.branches) drawPolyline(ctx, br, grow);

      // 5. Crisp white impact core star
      const coreGrad = ctx.createRadialGradient(f.x, f.y, 0.5, f.x, f.y, 14);
      coreGrad.addColorStop(0, `rgba(240, 252, 255, ${(0.75 * masterAlpha).toFixed(3)})`);
      coreGrad.addColorStop(1, "rgba(180, 234, 255, 0)");
      ctx.fillStyle = coreGrad;
      ctx.beginPath();
      ctx.arc(f.x, f.y, 14, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  };

  const step = (ts) => {
    if (!active || !ctx) return;

    const dt = Math.min(0.032, Math.max(0.004, (ts - lastTs) / 1000 || 0.016));
    lastTs = ts;
    const now = performance.now();

    ctx.clearRect(0, 0, w, h);

    // Apply decaying impact shake
    let sx = 0;
    let sy = 0;
    if (shakeAmp > 0.15) {
      sx = (Math.random() - 0.5) * shakeAmp * 2;
      sy = (Math.random() - 0.5) * shakeAmp * 2;
      shakeAmp *= Math.pow(0.0012, dt);
    } else {
      shakeAmp = 0;
    }

    ctx.save();
    ctx.translate(sx, sy);

    if (phase === "freezing") {
      phaseTime += dt;
      const p = clamp(phaseTime / FREEZE_DURATION, 0, 1);
      freezeT = easeOutCubic(p);

      // Ramp frost blur gently as ice closes in
      const blurPx = (freezeT * 4.5).toFixed(2);
      overlayEl.style.backdropFilter = `blur(${blurPx}px)`;
      overlayEl.style.webkitBackdropFilter = `blur(${blurPx}px)`;

      const holeScale = Math.max(0, 1 - freezeT);
      ctx.save();
      if (holeScale > 0.003) {
        ctx.beginPath();
        ctx.rect(-20, -20, w + 40, h + 40);
        traceJaggedHole(holeScale);
        ctx.clip("evenodd");
      }
      ctx.drawImage(frostCanvas, 0, 0, w, h);
      ctx.restore();

      // Bright crystalline leading edge along the encroaching freeze front
      if (holeScale > 0.01) {
        ctx.save();
        ctx.beginPath();
        traceJaggedHole(holeScale);
        ctx.strokeStyle = `rgba(218, 246, 255, ${(0.55 * (1 - holeScale * 0.25)).toFixed(3)})`;
        ctx.lineWidth = 3.2;
        ctx.shadowColor = "rgba(128, 214, 255, 0.75)";
        ctx.shadowBlur = 12;
        ctx.stroke();
        ctx.restore();
      }

      if (p >= 1) {
        phase = "frozen";
        freezeT = 1;
        frozenReadyAt = now;
        lastHitAt = 0;
      }
    } else if (phase === "frozen") {
      ctx.drawImage(frostCanvas, 0, 0, w, h);
      renderFractures(now, 1);

      // Auto-thaw if user stops hammering past the inactivity timeout
      const refTime = lastHitAt > 0 ? lastHitAt : frozenReadyAt;
      if (now - refTime >= THAW_IDLE_MS) {
        beginThaw();
      }
    } else if (phase === "thawing") {
      phaseTime += dt;
      const p = clamp(phaseTime / THAW_DURATION, 0, 1);
      freezeT = 1 - easeInOutCubic(p);

      const blurPx = (freezeT * 4.5).toFixed(2);
      overlayEl.style.backdropFilter = `blur(${blurPx}px)`;
      overlayEl.style.webkitBackdropFilter = `blur(${blurPx}px)`;

      // Ice melts outward from the middle back to the edges
      const holeScale = Math.max(0, 1 - freezeT);
      ctx.save();
      ctx.globalAlpha = clamp(1 - p * 0.35, 0, 1);
      if (holeScale > 0.003) {
        ctx.beginPath();
        ctx.rect(-20, -20, w + 40, h + 40);
        traceJaggedHole(holeScale);
        ctx.clip("evenodd");
      }
      ctx.drawImage(frostCanvas, 0, 0, w, h);
      ctx.restore();

      // Cracks soften and vanish as the ice warms
      renderFractures(now, clamp(1 - p * 1.9, 0, 1));

      // Glistening meltwater droplets rolling downward
      const dropAlphaScale = 1 - p;
      for (const d of droplets) {
        d.y += d.vy * dt;
        d.vy += 90 * dt;
        ctx.fillStyle = `rgba(216, 244, 255, ${(d.alpha * dropAlphaScale).toFixed(3)})`;
        ctx.beginPath();
        ctx.ellipse(d.x, d.y, d.r * 0.72, d.r * 1.45, 0, 0, Math.PI * 2);
        ctx.fill();
      }

      if (p >= 1) {
        ctx.restore();
        cleanup();
        return;
      }
    } else if (phase === "shattering") {
      phaseTime += dt;
      const sp = clamp(phaseTime / SHATTER_DURATION, 0, 1);

      // Brief icy flash at the moment of shatter
      if (phaseTime < 0.16) {
        const fa = (1 - phaseTime / 0.16) * 0.42;
        ctx.fillStyle = `rgba(220, 246, 255, ${fa.toFixed(3)})`;
        ctx.fillRect(-20, -20, w + 40, h + 40);
      }

      const chunkAlpha = clamp(1 - Math.pow(sp, 2.2), 0, 1);
      for (const ch of shatterChunks) {
        ch.vy += 1950 * dt;
        ch.cx += ch.vx * dt;
        ch.cy += ch.vy * dt;
        ch.rot += ch.omega * dt;

        ctx.save();
        ctx.translate(ch.cx, ch.cy);
        ctx.rotate(ch.rot);
        ctx.beginPath();
        ctx.moveTo(ch.pts[0].x, ch.pts[0].y);
        ctx.lineTo(ch.pts[1].x, ch.pts[1].y);
        ctx.lineTo(ch.pts[2].x, ch.pts[2].y);
        ctx.closePath();

        ctx.fillStyle = ch.specular
          ? `rgba(176, 228, 255, ${(ch.tint * chunkAlpha).toFixed(3)})`
          : `rgba(82, 168, 224, ${(ch.tint * chunkAlpha).toFixed(3)})`;
        ctx.fill();

        ctx.strokeStyle = `rgba(224, 248, 255, ${(0.72 * chunkAlpha).toFixed(3)})`;
        ctx.lineWidth = 1.1;
        ctx.stroke();
        ctx.restore();
      }

      if (sp >= 1 && !logoutFinished) {
        logoutFinished = true;
        ctx.restore();
        Promise.resolve(logoutPrepPromise).finally(() => {
          if (onLogoutComplete) onLogoutComplete();
        });
        return;
      }
    }

    // Update & render flying impact shards and frost mist
    for (let i = sparks.length - 1; i >= 0; i--) {
      const s = sparks[i];
      s.life += dt;
      if (s.life >= s.maxLife) {
        sparks.splice(i, 1);
        continue;
      }
      const lp = s.life / s.maxLife;
      const alpha = 1 - Math.pow(lp, 1.6);

      if (s.isMist) {
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        s.vx *= 0.94;
        s.vy *= 0.94;
        const r = s.size * (0.7 + lp * 0.9);
        const g = ctx.createRadialGradient(s.x, s.y, 0.5, s.x, s.y, r);
        g.addColorStop(0, `rgba(224, 246, 255, ${(alpha * 0.34).toFixed(3)})`);
        g.addColorStop(1, "rgba(180, 232, 255, 0)");
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
        ctx.fill();
      } else {
        s.vy += 1280 * dt;
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        s.rot += s.omega * dt;
        const sz = s.size;
        ctx.save();
        ctx.translate(s.x, s.y);
        ctx.rotate(s.rot);
        ctx.fillStyle = `rgba(170, 230, 255, ${(alpha * 0.85).toFixed(3)})`;
        ctx.strokeStyle = `rgba(232, 250, 255, ${(alpha * 0.85).toFixed(3)})`;
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.moveTo(0, -sz * 0.65);
        ctx.lineTo(sz * 0.52, -sz * 0.08);
        ctx.lineTo(sz * 0.18, sz * 0.56);
        ctx.lineTo(-sz * 0.48, sz * 0.28);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
    }

    ctx.restore();
    rafId = requestAnimationFrame(step);
  };

  const startFreeze = () => {
    if (active) return;
    active = true;
    phase = "freezing";
    phaseTime = 0;
    freezeT = 0;
    hits = 0;
    lastHitAt = 0;
    frozenReadyAt = 0;
    shakeAmp = 0;
    logoutPrepPromise = null;
    logoutFinished = false;
    fractures = [];
    sparks = [];
    droplets = [];
    shatterChunks = [];
    holeProfile = buildHoleProfile(48);

    // Dismiss mobile keyboard cleanly so the full viewport freezes
    if (document.activeElement && typeof document.activeElement.blur === "function") {
      document.activeElement.blur();
    }

    mountOverlay();
    canvasEl.addEventListener("pointerdown", handleHammerHit, { passive: false });
    window.addEventListener("resize", resizeCanvas);
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", resizeCanvas);
    }
    document.addEventListener("keydown", onKeyDown);

    vibe(14);
    lastTs = performance.now();
    rafId = requestAnimationFrame(step);
  };

  // Double-tap listener on the chat topbar title
  triggerEl.addEventListener("pointerdown", (e) => {
    if (active) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;

    const now = performance.now();
    const dist = Math.hypot(e.clientX - lastTapX, e.clientY - lastTapY);
    if (now - lastTapTime <= DOUBLE_TAP_MS && dist <= DOUBLE_TAP_DIST) {
      e.preventDefault();
      lastTapTime = 0;
      startFreeze();
    } else {
      lastTapTime = now;
      lastTapX = e.clientX;
      lastTapY = e.clientY;
    }
  });
}
