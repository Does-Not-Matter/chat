// Pull-Chain Light Switch (Verlet Physics) & Frozen Nailed Login Card Physics

export function createLoginFx({
  loginScreen,
  loginCard,
  fxLayer,
  cardShadowEl,
  lightDarkness,
  chainCanvas,
  pinFreezeWrap,
  pinInput,
  loginBtn,
  nailLeftEl,
  nailRightEl
}) {
  // Frozen Login Card Physics State
  let loginUnlocked = false;
  let loginPhysicsActive = false;
  let loginRafId = null;
  let lastFrameTs = 0;
  let lastShadowOpacity = -1;
  let fxCtx = null;
  let fxCanvasW = 0;
  let fxCanvasH = 0;

  const cardPhys = {
    state: "intact", // intact | hanging | falling | floor | dragging | airborne
    w: 0,
    h: 0,
    cx: 0,
    cy: 0,
    vx: 0,
    vy: 0,
    angle: 0,
    scale: 1,
    targetScale: 1,
    omega: 0,
    nailX: 0,
    nailY: 0,
    rx: 0,
    ry: 0,
    pinOffsetY: 0,
    pinW: 260,
    pinH: 48,
    floorHitOnce: false,
    targetRestAngle: 0.1,
    restAnglePicked: false,
    iceStage: 0,
    wallHits: 0,
    lastWallHitAt: 0,
    activePointerId: null,
    grabDX: 0,
    grabDY: 0,
    pointerHistory: []
  };
  const fxParticles = [];

  function vibe(pattern) {
    if (typeof navigator.vibrate === "function") {
      try { navigator.vibrate(pattern); } catch (_) {}
    }
  }

  function getViewport() {
    const vv = window.visualViewport;
    return {
      vw: vv ? vv.width : window.innerWidth,
      vh: vv ? vv.height : window.innerHeight
    };
  }

  function resizeFxCanvas() {
    if (!fxLayer || typeof fxLayer.getContext !== "function") return;
    const { vw, vh } = getViewport();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    fxCanvasW = vw;
    fxCanvasH = vh;
    fxLayer.width = Math.round(vw * dpr);
    fxLayer.height = Math.round(vh * dpr);
    fxCtx = fxLayer.getContext("2d");
    fxCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function getHalfExtents(angleRad, scale = cardPhys.scale) {
    const w = cardPhys.w * scale;
    const h = cardPhys.h * scale;
    const c = Math.abs(Math.cos(angleRad));
    const s = Math.abs(Math.sin(angleRad));
    return {
      hw: (w * c + h * s) * 0.5,
      hh: (w * s + h * c) * 0.5
    };
  }

  // Keeps horizontal/vertical travel space open on narrow or short mobile screens
  function getColHalfExtents(angleRad, vw, vh) {
    const { hw, hh } = getHalfExtents(angleRad, cardPhys.scale);
    const maxColHW = Math.max(cardPhys.w * cardPhys.scale * 0.5, vw * 0.5 - 24);
    const maxColHH = Math.max(cardPhys.h * cardPhys.scale * 0.5, vh * 0.5 - 24);
    return {
      hw,
      hh,
      colHW: Math.min(hw, maxColHW),
      colHH: Math.min(hh, maxColHH)
    };
  }

  function normalizeAngle(rad) {
    return Math.atan2(Math.sin(rad), Math.cos(rad));
  }

  function applyCardTransformAndShadow() {
    if (!cardPhys.w) return;
    loginCard.style.transform = `translate3d(${cardPhys.cx - cardPhys.w / 2}px, ${cardPhys.cy - cardPhys.h / 2}px, 0) rotate(${cardPhys.angle}rad) scale(${cardPhys.scale.toFixed(4)})`;

    if (!cardShadowEl) return;
    const { vh } = getViewport();
    const { hh } = getHalfExtents(cardPhys.angle, cardPhys.scale);
    const gap = Math.max(0, (vh - hh) - cardPhys.cy);
    const maxGap = Math.max(120, vh * 0.35);
    const proximity = 1 - Math.min(gap / maxGap, 1);

    if (Math.abs(proximity - lastShadowOpacity) >= 0.01) {
      lastShadowOpacity = proximity;
      cardShadowEl.style.opacity = proximity.toFixed(2);
    }
  }

  function spawnParticle(kind, x, y, vx, vy, size, maxLife, rotSpeed) {
    fxParticles.push({
      kind,
      x,
      y,
      vx,
      vy,
      size,
      sizeY: size * (0.7 + Math.random() * 0.55),
      rot: Math.random() * Math.PI * 2,
      rotSpeed,
      life: 0,
      maxLife
    });
    ensureLoginLoop();
  }

  function burstIceShards(count, spreadX = 240, baseUp = 260, sizeMin = 5, sizeMax = 11) {
    const sc = cardPhys.scale;
    const c = Math.cos(cardPhys.angle);
    const s = Math.sin(cardPhys.angle);
    const scaledOffY = cardPhys.pinOffsetY * sc;
    const baseCX = cardPhys.cx - scaledOffY * s;
    const baseCY = cardPhys.cy + scaledOffY * c;
    const halfPinW = cardPhys.pinW * sc * 0.5;
    const halfPinH = cardPhys.pinH * sc * 0.5;

    for (let i = 0; i < count; i++) {
      const lx = (Math.random() - 0.5) * 2 * halfPinW;
      const ly = (Math.random() - 0.5) * 2 * halfPinH;
      const x = baseCX + lx * c - ly * s;
      const y = baseCY + lx * s + ly * c;
      const vx = (Math.random() - 0.5) * spreadX * 2;
      const vy = -Math.random() * baseUp - 55;
      const size = sizeMin + Math.random() * (sizeMax - sizeMin);
      spawnParticle("shard", x, y, vx, vy, size, 0.72 + Math.random() * 0.4, (Math.random() - 0.5) * 14);
    }
  }

  function setIceStage(nextStage) {
    if (nextStage <= cardPhys.iceStage) return;
    cardPhys.iceStage = nextStage;
    pinFreezeWrap.dataset.iceStage = String(nextStage);

    pinFreezeWrap.classList.remove("ice-hit");
    requestAnimationFrame(() => {
      pinFreezeWrap.classList.add("ice-hit");
    });

    if (nextStage === 1) {
      burstIceShards(5, 110, 150, 4, 7);
    } else if (nextStage === 2) {
      burstIceShards(8, 165, 200, 5, 9);
    } else if (nextStage === 3) {
      burstIceShards(12, 210, 240, 6, 10);
    } else if (nextStage >= 4) {
      burstIceShards(20, 310, 340, 6, 12);
      loginUnlocked = true;
      pinInput.disabled = false;
      loginBtn.disabled = false;
      pinFreezeWrap.classList.add("unlocked");
      vibe([24, 20, 38]);
    }
  }

  function lockCardIntoFixedCoords() {
    const rect = loginCard.getBoundingClientRect();
    const pinRect = pinFreezeWrap.getBoundingClientRect();
    cardPhys.w = rect.width;
    cardPhys.h = rect.height;
    cardPhys.cx = rect.left + rect.width / 2;
    cardPhys.cy = rect.top + rect.height / 2;
    cardPhys.nailX = rect.left + 18;
    cardPhys.nailY = rect.top + 18;
    cardPhys.rx = 18 - rect.width / 2;
    cardPhys.ry = 18 - rect.height / 2;
    cardPhys.pinOffsetY = (pinRect.top + pinRect.height / 2) - cardPhys.cy;
    cardPhys.pinW = pinRect.width;
    cardPhys.pinH = pinRect.height;

    loginCard.style.position = "fixed";
    loginCard.style.left = "0px";
    loginCard.style.top = "0px";
    loginCard.style.width = `${rect.width}px`;
    loginCard.style.margin = "0px";
    loginCard.style.transformOrigin = "center center";
    loginCard.classList.add("physics-active");
    applyCardTransformAndShadow();
  }

  function registerWallHit(side, impactSpeed) {
    const now = performance.now();
    if (now - cardPhys.lastWallHitAt < 220) return;
    cardPhys.lastWallHitAt = now;
    cardPhys.restAnglePicked = false;

    if (cardPhys.iceStage >= 1 && cardPhys.iceStage < 4) {
      cardPhys.wallHits += 1;
      const nextStage = Math.min(4, 1 + cardPhys.wallHits);
      if (nextStage < 4) {
        vibe(nextStage === 2 ? 20 : 24);
      }
      setIceStage(nextStage);
    } else if (impactSpeed > 180) {
      vibe(12);
    }

    const { vw } = getViewport();
    const wallX = side === "left" ? 6 : vw - 6;
    const dir = side === "left" ? 1 : -1;
    for (let i = 0; i < 4; i++) {
      spawnParticle(
        "shard",
        wallX,
        cardPhys.cy + (Math.random() - 0.5) * 90,
        dir * (60 + Math.random() * 140),
        -80 - Math.random() * 140,
        4 + Math.random() * 4,
        0.42 + Math.random() * 0.24,
        (Math.random() - 0.5) * 12
      );
    }
  }

  function stepLoginPhysics(ts) {
    if (!loginPhysicsActive) {
      loginRafId = null;
      return;
    }

    const dt = Math.min(0.032, (ts - lastFrameTs) / 1000 || 0.016);
    lastFrameTs = ts;
    const { vw, vh } = getViewport();
    const GRAVITY = 1900;
    let keepRunning = false;

    if (fxCtx && fxParticles.length > 0) {
      fxCtx.clearRect(0, 0, fxCanvasW, fxCanvasH);
      for (let i = fxParticles.length - 1; i >= 0; i--) {
        const p = fxParticles[i];
        p.life += dt;
        if (p.life >= p.maxLife) {
          fxParticles.splice(i, 1);
          continue;
        }
        p.vy += 1250 * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.rot += p.rotSpeed * dt;
        const alpha = 1 - Math.pow(p.life / p.maxLife, 1.8);

        fxCtx.save();
        fxCtx.translate(p.x, p.y);
        fxCtx.rotate(p.rot);
        if (p.kind === "nail") {
          fxCtx.fillStyle = `rgba(130, 136, 148, ${alpha.toFixed(2)})`;
          fxCtx.beginPath();
          fxCtx.arc(0, 0, 3.5, 0, Math.PI * 2);
          fxCtx.fill();
        } else {
          const w = p.size;
          const h = p.sizeY;
          fxCtx.fillStyle = `rgba(128, 210, 250, ${(alpha * 0.78).toFixed(2)})`;
          fxCtx.strokeStyle = `rgba(210, 244, 255, ${(alpha * 0.65).toFixed(2)})`;
          fxCtx.lineWidth = 0.8;
          fxCtx.beginPath();
          fxCtx.moveTo(0, -h * 0.55);
          fxCtx.lineTo(w * 0.55, -h * 0.12);
          fxCtx.lineTo(w * 0.22, h * 0.52);
          fxCtx.lineTo(-w * 0.45, h * 0.34);
          fxCtx.closePath();
          fxCtx.fill();
          fxCtx.stroke();
        }
        fxCtx.restore();
        keepRunning = true;
      }
    }

    if (cardPhys.state === "hanging") {
      const TARGET_ANGLE = 0.27;
      const alpha = -36 * (cardPhys.angle - TARGET_ANGLE) - 4.0 * cardPhys.omega;
      cardPhys.omega += alpha * dt;
      cardPhys.angle += cardPhys.omega * dt;

      const c = Math.cos(cardPhys.angle);
      const s = Math.sin(cardPhys.angle);
      cardPhys.cx = cardPhys.nailX - (cardPhys.rx * c - cardPhys.ry * s);
      cardPhys.cy = cardPhys.nailY - (cardPhys.rx * s + cardPhys.ry * c);
      applyCardTransformAndShadow();

      if (Math.abs(cardPhys.angle - TARGET_ANGLE) > 0.002 || Math.abs(cardPhys.omega) > 0.008) {
        keepRunning = true;
      } else {
        cardPhys.angle = TARGET_ANGLE;
        cardPhys.omega = 0;
      }
    } else if (cardPhys.state === "falling" || cardPhys.state === "airborne") {
      if (Math.abs(cardPhys.scale - cardPhys.targetScale) > 0.0008) {
        cardPhys.scale += (cardPhys.targetScale - cardPhys.scale) * Math.min(1, dt * 11);
        keepRunning = true;
      } else {
        cardPhys.scale = cardPhys.targetScale;
      }
      cardPhys.vy += GRAVITY * dt;
      cardPhys.vx *= Math.pow(0.99, dt * 60);
      cardPhys.omega *= Math.pow(0.955, dt * 60);

      const preFloor = getColHalfExtents(cardPhys.angle, vw, vh);
      if (cardPhys.cy < vh - preFloor.colHH - 4) {
        const airNormA = normalizeAngle(cardPhys.angle);
        cardPhys.angle = airNormA;
        cardPhys.omega += (-6.5 * airNormA - 2.6 * cardPhys.omega) * dt;
      }

      cardPhys.cx += cardPhys.vx * dt;
      cardPhys.cy += cardPhys.vy * dt;
      cardPhys.angle += cardPhys.omega * dt;

      const MAX_TILT = 0.55;
      if (cardPhys.angle > MAX_TILT) {
        cardPhys.angle = MAX_TILT;
        if (cardPhys.omega > 0) cardPhys.omega *= -0.25;
      } else if (cardPhys.angle < -MAX_TILT) {
        cardPhys.angle = -MAX_TILT;
        if (cardPhys.omega < 0) cardPhys.omega *= -0.25;
      }

      const { colHW, colHH } = getColHalfExtents(cardPhys.angle, vw, vh);

      if (cardPhys.cx <= colHW) {
        cardPhys.cx = colHW;
        if (cardPhys.vx < 0) {
          const impact = Math.abs(cardPhys.vx);
          cardPhys.vx = impact * 0.52;
          cardPhys.omega = Math.max(-2.6, Math.min(2.6, cardPhys.omega * 0.4 + Math.min(1.3, impact / 850)));
          if (cardPhys.state === "airborne" && impact >= 95) {
            registerWallHit("left", impact);
          }
        }
      } else if (cardPhys.cx >= vw - colHW) {
        cardPhys.cx = vw - colHW;
        if (cardPhys.vx > 0) {
          const impact = Math.abs(cardPhys.vx);
          cardPhys.vx = -impact * 0.52;
          cardPhys.omega = Math.max(-2.6, Math.min(2.6, cardPhys.omega * 0.4 - Math.min(1.3, impact / 850)));
          if (cardPhys.state === "airborne" && impact >= 95) {
            registerWallHit("right", impact);
          }
        }
      }

      if (cardPhys.cy <= colHH) {
        cardPhys.cy = colHH;
        if (cardPhys.vy < 0) {
          cardPhys.vy = -cardPhys.vy * 0.35;
          cardPhys.vx *= 0.88;
          cardPhys.omega *= 0.55;
        }
      }

      const floorY = vh - colHH;
      if (cardPhys.cy >= floorY) {
        cardPhys.cy = floorY;
        if (cardPhys.vy > 0) {
          const impact = cardPhys.vy;
          if (cardPhys.state === "falling" && !cardPhys.floorHitOnce && impact > 160) {
            cardPhys.floorHitOnce = true;
            vibe(26);
            setIceStage(1);
          } else if (impact > 280) {
            vibe(12);
          }
          cardPhys.vy = impact > 150 ? -impact * 0.28 : 0;
          cardPhys.vx *= 0.94;
          cardPhys.omega = cardPhys.omega * 0.35 + (cardPhys.vx / 4200);
        }

        if (Math.abs(cardPhys.vy) < 40) {
          cardPhys.vx *= Math.pow(0.945, dt * 60);
          const normA = normalizeAngle(cardPhys.angle);
          cardPhys.angle = normA;

          if (!cardPhys.restAnglePicked) {
            cardPhys.restAnglePicked = true;
            const dir = Math.abs(normA) > 0.025
              ? Math.sign(normA)
              : (Math.abs(cardPhys.vx) > 25 ? Math.sign(cardPhys.vx) : (Math.random() > 0.5 ? 1 : -1));
            cardPhys.targetRestAngle = dir * (0.045 + Math.min(0.055, Math.abs(normA) * 0.2));
          }

          const restore = -30 * (normA - cardPhys.targetRestAngle) - 11.2 * cardPhys.omega;
          cardPhys.omega += restore * dt;
        }
      }

      const post = getColHalfExtents(cardPhys.angle, vw, vh);
      if (cardPhys.cy > vh - post.colHH) cardPhys.cy = vh - post.colHH;
      if (cardPhys.cx < post.colHW) cardPhys.cx = post.colHW;
      if (cardPhys.cx > vw - post.colHW) cardPhys.cx = vw - post.colHW;

      applyCardTransformAndShadow();

      const settled =
        cardPhys.cy >= vh - post.colHH - 1.5 &&
        Math.abs(cardPhys.vx) < 8 &&
        Math.abs(cardPhys.vy) < 12 &&
        Math.abs(cardPhys.omega) < 0.04 &&
        Math.abs(normalizeAngle(cardPhys.angle) - cardPhys.targetRestAngle) < 0.012;

      if (settled) {
        cardPhys.vx = 0;
        cardPhys.vy = 0;
        cardPhys.omega = 0;
        cardPhys.angle = cardPhys.targetRestAngle;
        cardPhys.cy = vh - getColHalfExtents(cardPhys.angle, vw, vh).colHH;
        cardPhys.state = "floor";
        applyCardTransformAndShadow();
      } else {
        keepRunning = true;
      }
    } else if (cardPhys.state === "dragging") {
      applyCardTransformAndShadow();
      keepRunning = true;
    }

    if (keepRunning) {
      loginRafId = requestAnimationFrame(stepLoginPhysics);
    } else {
      loginRafId = null;
    }
  }

  function ensureLoginLoop() {
    if (!loginPhysicsActive) return;
    if (!loginRafId) {
      lastFrameTs = performance.now();
      loginRafId = requestAnimationFrame(stepLoginPhysics);
    }
  }

  function handleLoginViewportResize() {
    if (!loginPhysicsActive) return;
    resizeFxCanvas();
    if (cardPhys.state === "intact" || !cardPhys.w) return;
    const { vw, vh } = getViewport();
    const { colHW, colHH } = getColHalfExtents(cardPhys.angle, vw, vh);
    if (cardPhys.cx < colHW) cardPhys.cx = colHW;
    if (cardPhys.cx > vw - colHW) cardPhys.cx = vw - colHW;
    if (cardPhys.cy > vh - colHH) cardPhys.cy = vh - colHH;
    if (cardPhys.cy < colHH) cardPhys.cy = colHH;
    if (cardPhys.state === "floor") {
      cardPhys.cy = vh - colHH;
    }
    applyCardTransformAndShadow();
  }

  function startPhysics() {
    loginPhysicsActive = true;
    resizeFxCanvas();
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", handleLoginViewportResize);
    } else {
      window.addEventListener("resize", handleLoginViewportResize);
    }

    loginCard.addEventListener("pointerdown", (e) => {
      if (!loginPhysicsActive) return;
      if (e.target.closest(".user-btn")) return;
      if (loginUnlocked && e.target.closest("#pin-input, #login-btn")) return;

      if (cardPhys.state === "intact") {
        lockCardIntoFixedCoords();
        nailRightEl.classList.add("snapped");
        spawnParticle("nail", cardPhys.cx + cardPhys.w / 2 - 18, cardPhys.cy - cardPhys.h / 2 + 18, 95, -180, 7, 0.75, 9);
        cardPhys.state = "hanging";
        cardPhys.omega = 2.6;
        vibe(16);
        ensureLoginLoop();
        return;
      }

      if (cardPhys.state === "hanging") {
        nailLeftEl.classList.add("snapped");
        spawnParticle("nail", cardPhys.nailX, cardPhys.nailY, -90, -160, 7, 0.75, -8);
        cardPhys.state = "falling";
        cardPhys.targetScale = 0.875;
        cardPhys.restAnglePicked = false;
        cardPhys.vx = -cardPhys.omega * (cardPhys.cy - cardPhys.nailY) * 0.16;
        cardPhys.vy = 55;
        cardPhys.omega = cardPhys.omega * 0.25 - 0.35;
        vibe(14);
        ensureLoginLoop();
        return;
      }

      if (cardPhys.state === "floor" || cardPhys.state === "airborne" || (cardPhys.state === "falling" && cardPhys.floorHitOnce)) {
        cardPhys.activePointerId = e.pointerId;
        cardPhys.grabDX = e.clientX - cardPhys.cx;
        cardPhys.grabDY = e.clientY - cardPhys.cy;
        cardPhys.state = "dragging";
        cardPhys.vx = 0;
        cardPhys.vy = 0;
        cardPhys.pointerHistory = [{ x: e.clientX, y: e.clientY, t: performance.now() }];
        loginCard.classList.add("dragging");
        try { loginCard.setPointerCapture(e.pointerId); } catch (_) {}
        ensureLoginLoop();
      }
    });

    loginCard.addEventListener("pointermove", (e) => {
      if (cardPhys.state !== "dragging" || e.pointerId !== cardPhys.activePointerId) return;
      const { vw, vh } = getViewport();
      const { colHW, colHH } = getColHalfExtents(cardPhys.angle, vw, vh);

      const nextCx = Math.max(colHW - 6, Math.min(vw - colHW + 6, e.clientX - cardPhys.grabDX));
      const nextCy = Math.max(colHH - 6, Math.min(vh - colHH + 6, e.clientY - cardPhys.grabDY));
      const moveDx = nextCx - cardPhys.cx;

      cardPhys.cx = nextCx;
      cardPhys.cy = nextCy;
      cardPhys.angle = Math.max(-0.28, Math.min(0.28, normalizeAngle(cardPhys.angle + moveDx * 0.0011)));

      const now = performance.now();
      cardPhys.pointerHistory.push({ x: e.clientX, y: e.clientY, t: now });
      while (cardPhys.pointerHistory.length > 2 && now - cardPhys.pointerHistory[0].t > 110) {
        cardPhys.pointerHistory.shift();
      }
    });

    const endDrag = (e) => {
      if (cardPhys.state !== "dragging" || e.pointerId !== cardPhys.activePointerId) return;
      loginCard.classList.remove("dragging");
      try { loginCard.releasePointerCapture(e.pointerId); } catch (_) {}
      cardPhys.activePointerId = null;

      let vx = 0;
      let vy = 0;
      const hist = cardPhys.pointerHistory;
      if (hist.length >= 2) {
        const first = hist[0];
        const last = hist[hist.length - 1];
        const dtSec = Math.max(0.012, (last.t - first.t) / 1000);
        vx = Math.max(-2200, Math.min(2200, (last.x - first.x) / dtSec));
        vy = Math.max(-2000, Math.min(2000, (last.y - first.y) / dtSec));
      }

      cardPhys.vx = vx;
      cardPhys.vy = vy;
      const torque = (cardPhys.grabDX * vy - cardPhys.grabDY * vx) / 260000;
      cardPhys.omega = Math.max(-2.6, Math.min(2.6, torque));
      cardPhys.restAnglePicked = false;
      cardPhys.state = "airborne";
      ensureLoginLoop();
    };

    loginCard.addEventListener("pointerup", endDrag);
    loginCard.addEventListener("pointercancel", endDrag);
  }

  // Overhead Pull-Chain Light Switch (Verlet Physics)
  let chainCtx = null;
  let chainRafId = null;
  let chainLastTs = 0;
  let chainW = 0;
  let chainH = 0;
  let chainActive = false;
  let lightActivated = false;
  let chainHiding = false;
  let chainFadeTimer = null;

  const CHAIN_NODES = 14;
  const BASE_SOCKET_Y = 10;
  const MAX_PULL = 86;
  const CLICK_THRESHOLD = 56;
  const ZIP_ANTICIPATE_DUR = 0.084;
  const ZIP_UP_DUR = 0.2625;
  const ZIP_BONK_DUR = 0.1365;
  const ZIP_POP_DUR = 0.147;
  const ZIP_CANOPY_DUR = ZIP_BONK_DUR + ZIP_POP_DUR;

  const chainState = {
    anchorX: 0,
    totalLen: 185,
    segLen: 14,
    housingPull: 0,
    housingVel: 0,
    pullArmed: false,
    releasePull: 0,
    nodes: [],
    dragging: false,
    pointerId: null,
    grabIdx: -1,
    grabOffX: 0,
    grabOffY: 0,
    ptrX: 0,
    ptrY: 0,
    prevPtrX: 0,
    prevPtrY: 0,
    lastPtrTime: 0,
    smoothFobAngle: 0,
    glowPhase: 0,
    zipPhase: "none", // "none" | "anticipate" | "zipping" | "canopy"
    zipTime: 0,
    zipOffsetY: 0,
    zipStretch: 1,
    zipCanopyY: 0,
    zipCanopyScaleX: 1,
    zipCanopyScaleY: 1,
    zipStartNodes: null,
    zipStartAnchorX: 0,
    zipStartAngle: 0
  };

  function initChainGeometry() {
    if (!chainCanvas) return;
    const { vw, vh } = getViewport();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    chainW = vw;
    chainH = vh;
    chainCanvas.width = Math.round(vw * dpr);
    chainCanvas.height = Math.round(vh * dpr);
    chainCtx = chainCanvas.getContext("2d");
    chainCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

    chainState.anchorX = vw * 0.5;
    chainState.totalLen = Math.min(205, Math.max(145, vh * 0.265));
    chainState.segLen = chainState.totalLen / (CHAIN_NODES - 1);

    if (chainState.nodes.length === 0) {
      for (let i = 0; i < CHAIN_NODES; i++) {
        const ratio = i / (CHAIN_NODES - 1);
        const y = BASE_SOCKET_Y + i * chainState.segLen;
        const sway = Math.sin(ratio * Math.PI * 0.65) * 1.1;
        chainState.nodes.push({
          x: chainState.anchorX + ratio * 5,
          y,
          px: chainState.anchorX + ratio * 5 - sway,
          py: y
        });
      }
    } else {
      chainState.nodes[0].x = chainState.anchorX;
      chainState.nodes[0].y = BASE_SOCKET_Y;
    }
  }

  function traceStringPath(ctx, anchorX, nodes) {
    ctx.beginPath();
    ctx.moveTo(anchorX, 4);
    ctx.lineTo(nodes[0].x, nodes[0].y);
    for (let i = 1; i < nodes.length - 1; i++) {
      const mx = (nodes[i].x + nodes[i + 1].x) * 0.5;
      const my = (nodes[i].y + nodes[i + 1].y) * 0.5;
      ctx.quadraticCurveTo(nodes[i].x, nodes[i].y, mx, my);
    }
    const last = nodes[nodes.length - 1];
    ctx.lineTo(last.x, last.y);
  }

  function findGrabNode(x, y) {
    const fob = chainState.nodes[CHAIN_NODES - 1];
    const prev = chainState.nodes[CHAIN_NODES - 2];
    const dx = fob.x - prev.x;
    const dy = fob.y - prev.y;
    const len = Math.hypot(dx, dy) || 1;
    const bulbCX = fob.x + (dx / len) * 16;
    const bulbCY = fob.y + (dy / len) * 16;
    if (Math.hypot(x - bulbCX, y - bulbCY) <= 46) {
      return CHAIN_NODES - 1;
    }

    let bestIdx = -1;
    let bestDist = 36;
    for (let i = CHAIN_NODES - 1; i >= 6; i--) {
      const n = chainState.nodes[i];
      const d = Math.hypot(x - n.x, y - n.y);
      if (d <= 34 && d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  function hideAndDisposeChain() {
    if (chainHiding) return;
    chainHiding = true;
    chainState.dragging = false;
    chainState.grabIdx = -1;
    chainState.zipPhase = "none";
    stopLightChain();
    chainCanvas.style.display = "none";
    if (lightDarkness) lightDarkness.style.display = "none";
  }

  function turnLightOn() {
    if (lightActivated) return;
    lightActivated = true;
    vibe([22, 14, 10]);
    loginScreen.classList.add("light-on");
  }

  function stepLightChain(ts) {
    if (!chainActive || !chainCtx) {
      chainRafId = null;
      return;
    }

    const dt = Math.min(0.025, Math.max(0.004, (ts - chainLastTs) / 1000 || 0.016));
    chainLastTs = ts;
    chainState.glowPhase += dt;

    const { nodes, anchorX, segLen } = chainState;
    const isZipping = chainState.zipPhase !== "none";

    if (!isZipping) {
      const isDragging = chainState.dragging && chainState.grabIdx >= 0;
      const grabIdx = chainState.grabIdx;

      let pinnedX = 0;
      let pinnedY = 0;
      let maxReach = 0;
      let tautFactor = 0;

      if (isDragging) {
        const restDist = grabIdx * segLen;
        const rawTargetX = chainState.ptrX - chainState.grabOffX;
        const rawTargetY = chainState.ptrY - chainState.grabOffY;
        const rawDX = rawTargetX - anchorX;
        const rawDY = Math.max(6, rawTargetY - BASE_SOCKET_Y);

        const radialExcess = Math.hypot(rawDX, rawDY) - restDist;
        const targetPull = radialExcess > 0 ? Math.min(MAX_PULL, radialExcess * 0.92) : 0;
        chainState.housingPull += (targetPull - chainState.housingPull) * Math.min(1, dt * 22);
        chainState.housingVel = 0;

        if (!chainState.pullArmed && chainState.housingPull >= CLICK_THRESHOLD) {
          chainState.pullArmed = true;
          vibe(18);
        } else if (chainState.pullArmed && chainState.housingPull < CLICK_THRESHOLD - 2) {
          chainState.pullArmed = false;
          vibe(8);
        }

        const absDX = Math.abs(rawDX);
        const pullFactor = Math.min(1, chainState.housingPull / 16);
        let effectiveDX = rawDX;
        if (absDX < 36 && pullFactor > 0) {
          const t = absDX / 36;
          const smooth = t * t * (3 - 2 * t);
          const keep = (1 - pullFactor * 0.72) + (pullFactor * 0.72) * smooth;
          effectiveDX = rawDX * keep;
        }

        maxReach = restDist + chainState.housingPull;
        const d = Math.hypot(effectiveDX, rawDY);
        if (d > maxReach && d > 0) {
          pinnedX = anchorX + (effectiveDX / d) * maxReach;
          pinnedY = BASE_SOCKET_Y + (rawDY / d) * maxReach;
        } else {
          pinnedX = anchorX + effectiveDX;
          pinnedY = BASE_SOCKET_Y + rawDY;
        }

        tautFactor = Math.max(
          d >= maxReach - 6 ? 1 : 0,
          Math.min(1, chainState.housingPull / 12)
        );
      } else {
        const springAcc = -195 * chainState.housingPull - 25 * chainState.housingVel;
        chainState.housingVel += springAcc * dt;
        chainState.housingPull += chainState.housingVel * dt;
        if (chainState.housingPull < 0) {
          chainState.housingPull = 0;
          chainState.housingVel *= -0.15;
        }
      }

      const gravityStep = 1850 * dt * dt;
      const damp = isDragging ? 0.96 : 0.986;
      for (let i = 1; i < CHAIN_NODES; i++) {
        if (isDragging && i === grabIdx) continue;
        const n = nodes[i];
        const vx = Math.max(-18, Math.min(18, (n.x - n.px) * damp));
        const vy = Math.max(-18, Math.min(18, (n.y - n.py) * damp));
        n.px = n.x;
        n.py = n.y;
        n.x += vx;
        n.y += vy + gravityStep;
      }

      const upperSegLen = isDragging
        ? segLen + chainState.housingPull / Math.max(1, grabIdx)
        : segLen + chainState.housingPull / (CHAIN_NODES - 1);

      for (let iter = 0; iter < 24; iter++) {
        nodes[0].x = anchorX;
        nodes[0].y = BASE_SOCKET_Y;
        if (isDragging) {
          nodes[grabIdx].x = pinnedX;
          nodes[grabIdx].y = pinnedY;
        }

        for (let i = 0; i < CHAIN_NODES - 1; i++) {
          const a = nodes[i];
          const b = nodes[i + 1];
          const targetLen = !isDragging || i < grabIdx ? upperSegLen : segLen;
          const cdx = b.x - a.x;
          const cdy = b.y - a.y;
          const dist = Math.hypot(cdx, cdy) || 0.0001;
          const diff = (dist - targetLen) / dist;

          const aPinned = i === 0 || (isDragging && i === grabIdx);
          const bPinned = isDragging && i + 1 === grabIdx;

          if (aPinned && !bPinned) {
            b.x -= cdx * diff;
            b.y -= cdy * diff;
          } else if (!aPinned && bPinned) {
            a.x += cdx * diff;
            a.y += cdy * diff;
          } else if (!aPinned && !bPinned) {
            a.x += cdx * diff * 0.5;
            a.y += cdy * diff * 0.5;
            b.x -= cdx * diff * 0.5;
            b.y -= cdy * diff * 0.5;
          }
        }
      }

      if (isDragging && tautFactor > 0.01) {
        const straighten = tautFactor * 0.42;
        for (let i = 1; i < grabIdx; i++) {
          const t = i / grabIdx;
          const lineX = anchorX + (pinnedX - anchorX) * t;
          const lineY = BASE_SOCKET_Y + (pinnedY - BASE_SOCKET_Y) * t;
          const n = nodes[i];
          n.x += (lineX - n.x) * straighten;
          n.y += (lineY - n.y) * straighten;
          n.px = n.x + (n.px - n.x) * (1 - tautFactor * 0.55);
          n.py = n.y + (n.py - n.y) * (1 - tautFactor * 0.55);
        }
      }

      const fobRef = nodes[CHAIN_NODES - 1];
      const prevRef = nodes[CHAIN_NODES - 2];
      const rawFobAngle = Math.atan2(fobRef.y - prevRef.y, fobRef.x - prevRef.x) - Math.PI / 2;
      const angleDiff = Math.atan2(
        Math.sin(rawFobAngle - chainState.smoothFobAngle),
        Math.cos(rawFobAngle - chainState.smoothFobAngle)
      );
      chainState.smoothFobAngle += angleDiff * Math.min(1, dt * 20);
    } else {
      chainState.zipTime += dt;

      if (chainState.zipPhase === "anticipate") {
        const p = Math.min(1, chainState.zipTime / ZIP_ANTICIPATE_DUR);
        const ease = Math.sin(p * Math.PI * 0.5);
        chainState.zipOffsetY = 8 * ease;
        chainState.zipStretch = 1 - 0.09 * ease;
        chainState.zipCanopyY = 1.6 * ease;
        chainState.zipCanopyScaleX = 1;
        chainState.zipCanopyScaleY = 1;

        for (let i = 0; i < CHAIN_NODES; i++) {
          const sn = chainState.zipStartNodes[i];
          const dx = sn.x - chainState.zipStartAnchorX;
          nodes[i].x = anchorX + dx * (1 - 0.35 * ease);
          nodes[i].y = sn.y + chainState.zipOffsetY;
        }
        chainState.smoothFobAngle = chainState.zipStartAngle * (1 - 0.4 * ease);

        if (p >= 1) {
          chainState.zipPhase = "zipping";
          chainState.zipTime = 0;
          vibe(10);
        }
      } else if (chainState.zipPhase === "zipping") {
        const t = Math.min(1, chainState.zipTime / ZIP_UP_DUR);
        const startFob = chainState.zipStartNodes[CHAIN_NODES - 1];
        const distToHide = (startFob.y + 34) - BASE_SOCKET_Y + 8;

        chainState.zipOffsetY = 8 - distToHide * Math.pow(t, 2.25);
        chainState.zipStretch = 1 + 0.36 * Math.sin(t * Math.PI);
        chainState.zipCanopyY = 1.6 * (1 - Math.min(1, t * 4));
        chainState.zipCanopyScaleX = 1;
        chainState.zipCanopyScaleY = 1;

        const wiggle = Math.sin(t * 26) * (1 - t) * 4.5;
        const straighten = Math.min(1, t * 2.1);
        for (let i = 0; i < CHAIN_NODES; i++) {
          const sn = chainState.zipStartNodes[i];
          const ratio = i / (CHAIN_NODES - 1);
          const dx = sn.x - chainState.zipStartAnchorX;
          nodes[i].x = anchorX + dx * (1 - straighten) + wiggle * ratio;
          nodes[i].y = sn.y + chainState.zipOffsetY;
        }
        chainState.smoothFobAngle = chainState.zipStartAngle * (1 - Math.min(1, t * 2.5));

        if (t >= 0.48 && !lightActivated) {
          turnLightOn();
        }

        if (t >= 1) {
          chainState.zipPhase = "canopy";
          chainState.zipTime = 0;
          chainState.zipCanopyY = 0;
          vibe(14);
        }
      } else if (chainState.zipPhase === "canopy") {
        if (chainState.zipTime <= ZIP_BONK_DUR) {
          const p = chainState.zipTime / ZIP_BONK_DUR;
          const bounce = Math.sin(p * Math.PI);
          chainState.zipCanopyScaleX = 1 + 0.36 * bounce;
          chainState.zipCanopyScaleY = 1 - 0.44 * bounce;
          chainState.zipCanopyY = -2.2 * bounce;
        } else {
          const p = Math.min(1, (chainState.zipTime - ZIP_BONK_DUR) / ZIP_POP_DUR);
          chainState.zipCanopyScaleX = 1 - 0.22 * p;
          chainState.zipCanopyScaleY = 1 + 0.3 * p;
          chainState.zipCanopyY = -26 * Math.pow(p, 2.5);
        }

        if (chainState.zipTime >= ZIP_CANOPY_DUR) {
          hideAndDisposeChain();
          return;
        }
      }
    }

    chainCtx.clearRect(0, 0, chainW, chainH);

    const fob = nodes[CHAIN_NODES - 1];
    const pullPct = Math.min(1, chainState.housingPull / CLICK_THRESHOLD);
    const glow = lightActivated ? 1 : pullPct;
    const lerp = (a, b, t) => Math.round(a + (b - a) * t);

    if (chainState.zipPhase !== "canopy") {
      chainCtx.save();
      chainCtx.beginPath();
      chainCtx.rect(0, 6 + chainState.zipCanopyY, chainW, chainH);
      chainCtx.clip();

      if (chainState.zipPhase === "zipping") {
        const zt = Math.min(1, chainState.zipTime / ZIP_UP_DUR);
        if (zt > 0.08) {
          const lineLen = 14 + 42 * zt;
          const lineAlpha = (0.28 + 0.34 * zt) * (1 - Math.max(0, (zt - 0.85) / 0.15));
          chainCtx.strokeStyle = `rgba(255, 246, 224, ${lineAlpha.toFixed(3)})`;
          chainCtx.lineWidth = 1.4;
          chainCtx.lineCap = "round";
          const lines = [
            { ox: -13, oy: 12, len: lineLen * 0.85 },
            { ox: 13, oy: 16, len: lineLen * 0.72 },
            { ox: -6, oy: 30, len: lineLen },
            { ox: 7, oy: 34, len: lineLen * 0.62 }
          ];
          for (const l of lines) {
            chainCtx.beginPath();
            chainCtx.moveTo(fob.x + l.ox, fob.y + l.oy);
            chainCtx.lineTo(fob.x + l.ox, fob.y + l.oy + l.len);
            chainCtx.stroke();
          }
        }
      }

      // 1. Pearl-ivory braided pull cord
      chainCtx.lineCap = "round";
      chainCtx.lineJoin = "round";

      chainCtx.strokeStyle = "rgba(6, 8, 12, 0.72)";
      chainCtx.lineWidth = 3.4;
      traceStringPath(chainCtx, anchorX, nodes);
      chainCtx.stroke();

      chainCtx.strokeStyle = "#f4f2ec";
      chainCtx.lineWidth = 2.05;
      traceStringPath(chainCtx, anchorX, nodes);
      chainCtx.stroke();

      const cordGlowGrad = chainCtx.createLinearGradient(fob.x, fob.y - 54, fob.x, fob.y);
      cordGlowGrad.addColorStop(0, "rgba(255, 224, 152, 0)");
      cordGlowGrad.addColorStop(1, `rgba(255, 228, 162, ${(0.22 + glow * 0.6).toFixed(2)})`);
      chainCtx.strokeStyle = cordGlowGrad;
      chainCtx.lineWidth = 2.35;
      traceStringPath(chainCtx, anchorX, nodes);
      chainCtx.stroke();

      const weaveOffset = isZipping ? -chainState.zipOffsetY : -chainState.housingPull;
      chainCtx.save();
      chainCtx.setLineDash([2.0, 3.2]);
      chainCtx.lineDashOffset = weaveOffset;
      chainCtx.strokeStyle = "rgba(116, 114, 108, 0.34)";
      chainCtx.lineWidth = 1.65;
      traceStringPath(chainCtx, anchorX, nodes);
      chainCtx.stroke();

      chainCtx.lineDashOffset = weaveOffset + 2.6;
      chainCtx.strokeStyle = "rgba(255, 255, 255, 0.65)";
      chainCtx.lineWidth = 0.75;
      traceStringPath(chainCtx, anchorX, nodes);
      chainCtx.stroke();
      chainCtx.restore();

      // 2. Minimalist glass pendant bulb with volume-preserving squash & stretch
      chainCtx.save();
      chainCtx.translate(fob.x, fob.y);
      chainCtx.rotate(chainState.smoothFobAngle);
      if (chainState.zipStretch !== 1) {
        const sy = chainState.zipStretch;
        chainCtx.scale(1 / Math.sqrt(sy), sy);
      }

      const basePulse = 0.16 + 0.05 * Math.sin(chainState.glowPhase * 2.1);
      const haloAlpha = Math.min(0.72, basePulse + glow * 0.48);
      const haloRadius = 24 + glow * 22;
      const haloGrad = chainCtx.createRadialGradient(0, 17.5, 2, 0, 17.5, haloRadius);
      haloGrad.addColorStop(
        0,
        `rgba(${lerp(250, 255, glow)}, ${lerp(218, 236, glow)}, ${lerp(168, 176, glow)}, ${haloAlpha.toFixed(3)})`
      );
      haloGrad.addColorStop(0.42, `rgba(250, 196, 102, ${(0.05 + glow * 0.26).toFixed(3)})`);
      haloGrad.addColorStop(1, "rgba(250, 196, 102, 0)");
      chainCtx.fillStyle = haloGrad;
      chainCtx.beginPath();
      chainCtx.arc(0, 17.5, haloRadius, 0, Math.PI * 2);
      chainCtx.fill();

      chainCtx.beginPath();
      chainCtx.moveTo(-4.0, 6.2);
      chainCtx.bezierCurveTo(-4.1, 10.6, -9.4, 12.2, -9.4, 17.5);
      chainCtx.arc(0, 17.5, 9.4, Math.PI, 0, true);
      chainCtx.bezierCurveTo(9.4, 12.2, 4.1, 10.6, 4.0, 6.2);
      chainCtx.closePath();

      const glassGrad = chainCtx.createRadialGradient(0, 16.8, 0.8, 0, 17.6, 11.4);
      glassGrad.addColorStop(
        0,
        `rgba(${lerp(255, 255, glow)}, ${lerp(240, 252, glow)}, ${lerp(208, 232, glow)}, ${(0.62 + glow * 0.36).toFixed(2)})`
      );
      glassGrad.addColorStop(
        0.45,
        `rgba(${lerp(220, 255, glow)}, ${lerp(196, 212, glow)}, ${lerp(154, 118, glow)}, ${(0.34 + glow * 0.56).toFixed(2)})`
      );
      glassGrad.addColorStop(
        1,
        `rgba(${lerp(136, 224, glow)}, ${lerp(150, 154, glow)}, ${lerp(168, 72, glow)}, ${(0.24 + glow * 0.44).toFixed(2)})`
      );
      chainCtx.fillStyle = glassGrad;
      chainCtx.fill();

      chainCtx.strokeStyle = `rgba(${lerp(226, 255, glow)}, ${lerp(232, 246, glow)}, ${lerp(240, 212, glow)}, ${(0.48 + glow * 0.4).toFixed(2)})`;
      chainCtx.lineWidth = 0.9;
      chainCtx.stroke();

      const coreGlowGrad = chainCtx.createRadialGradient(0, 16.8, 0.5, 0, 16.8, 7.2);
      coreGlowGrad.addColorStop(0, `rgba(255, 252, 236, ${(0.38 + glow * 0.62).toFixed(2)})`);
      coreGlowGrad.addColorStop(1, "rgba(255, 214, 122, 0)");
      chainCtx.fillStyle = coreGlowGrad;
      chainCtx.beginPath();
      chainCtx.arc(0, 16.8, 7.2, 0, Math.PI * 2);
      chainCtx.fill();

      chainCtx.strokeStyle = `rgba(${lerp(246, 255, glow)}, ${lerp(212, 255, glow)}, ${lerp(144, 248, glow)}, ${(0.62 + glow * 0.38).toFixed(2)})`;
      chainCtx.lineWidth = 1.05;
      chainCtx.beginPath();
      chainCtx.moveTo(-2.1, 8.6);
      chainCtx.lineTo(-2.4, 17.0);
      chainCtx.arc(0, 17.0, 2.4, Math.PI, 0, true);
      chainCtx.lineTo(2.1, 8.6);
      chainCtx.stroke();

      chainCtx.strokeStyle = `rgba(255, 255, 255, ${(0.42 + glow * 0.28).toFixed(2)})`;
      chainCtx.lineWidth = 1.3;
      chainCtx.beginPath();
      chainCtx.moveTo(-5.8, 13.8);
      chainCtx.quadraticCurveTo(-7.1, 17.8, -4.4, 22.0);
      chainCtx.stroke();

      chainCtx.strokeStyle = `rgba(255, 248, 228, ${(0.28 + glow * 0.25).toFixed(2)})`;
      chainCtx.lineWidth = 0.85;
      chainCtx.beginPath();
      chainCtx.moveTo(5.2, 21.8);
      chainCtx.quadraticCurveTo(6.7, 19.6, 6.4, 17.2);
      chainCtx.stroke();

      const socketGrad = chainCtx.createLinearGradient(-4.5, 0, 4.5, 0);
      socketGrad.addColorStop(0, "#4a4032");
      socketGrad.addColorStop(0.35, "#e6d2aa");
      socketGrad.addColorStop(0.6, "#b79c6c");
      socketGrad.addColorStop(1, "#3f3628");
      chainCtx.fillStyle = socketGrad;
      chainCtx.beginPath();
      chainCtx.roundRect(-4.1, 0.2, 8.2, 6.8, [2, 2, 1, 1]);
      chainCtx.fill();

      chainCtx.strokeStyle = "rgba(46, 38, 26, 0.45)";
      chainCtx.lineWidth = 0.7;
      chainCtx.beginPath();
      chainCtx.moveTo(-4.0, 4.2);
      chainCtx.lineTo(4.0, 4.2);
      chainCtx.stroke();

      const crimpGrad = chainCtx.createRadialGradient(-0.6, -0.6, 0.3, 0, 0, 2.5);
      crimpGrad.addColorStop(0, "#f2e4c4");
      crimpGrad.addColorStop(1, "#6b5a40");
      chainCtx.fillStyle = crimpGrad;
      chainCtx.beginPath();
      chainCtx.arc(0, 0, 2.2, 0, Math.PI * 2);
      chainCtx.fill();

      chainCtx.restore();
      chainCtx.restore();
    }

    if (chainState.zipPhase === "canopy" && chainState.zipTime <= ZIP_BONK_DUR) {
      const pp = Math.min(1, chainState.zipTime / ZIP_BONK_DUR);
      const rIn = 8 + 10 * pp;
      const rOut = 15 + 14 * pp;
      const popAlpha = (1 - pp) * 0.88;
      chainCtx.save();
      chainCtx.strokeStyle = `rgba(255, 240, 198, ${popAlpha.toFixed(3)})`;
      chainCtx.lineWidth = 1.8 * (1 - pp * 0.45);
      chainCtx.lineCap = "round";
      for (const ang of [0.32, 0.96, Math.PI - 0.96, Math.PI - 0.32]) {
        chainCtx.beginPath();
        chainCtx.moveTo(anchorX + Math.cos(ang) * rIn, 9 + Math.sin(ang) * rIn * 0.72);
        chainCtx.lineTo(anchorX + Math.cos(ang) * rOut, 9 + Math.sin(ang) * rOut * 0.72);
        chainCtx.stroke();
      }
      chainCtx.restore();
    }

    // 3. Brushed satin-brass ceiling canopy
    chainCtx.save();
    chainCtx.translate(anchorX, chainState.zipCanopyY);
    chainCtx.scale(chainState.zipCanopyScaleX, chainState.zipCanopyScaleY);

    const canopyGrad = chainCtx.createLinearGradient(-20, 0, 20, 0);
    canopyGrad.addColorStop(0, "#38342e");
    canopyGrad.addColorStop(0.28, "#8c8170");
    canopyGrad.addColorStop(0.5, "#cfc1a6");
    canopyGrad.addColorStop(0.75, "#7c7262");
    canopyGrad.addColorStop(1, "#2d2a25");
    chainCtx.fillStyle = canopyGrad;
    chainCtx.beginPath();
    chainCtx.roundRect(-20, -2, 40, 10.5, [0, 0, 10, 10]);
    chainCtx.fill();

    chainCtx.strokeStyle = "rgba(255, 244, 218, 0.28)";
    chainCtx.lineWidth = 0.8;
    chainCtx.beginPath();
    chainCtx.moveTo(-13, 8.2);
    chainCtx.lineTo(13, 8.2);
    chainCtx.stroke();

    chainCtx.fillStyle = "#14161b";
    chainCtx.beginPath();
    chainCtx.ellipse(0, 9.6, 3.6, 1.45, 0, 0, Math.PI * 2);
    chainCtx.fill();
    chainCtx.strokeStyle = "rgba(232, 216, 184, 0.45)";
    chainCtx.lineWidth = 0.75;
    chainCtx.stroke();

    chainCtx.restore();

    chainRafId = requestAnimationFrame(stepLightChain);
  }

  function handleChainResize() {
    if (!chainActive) return;
    initChainGeometry();
  }

  function startChain() {
    if (!chainCanvas) {
      loginScreen.classList.add("light-on");
      return;
    }

    chainActive = true;
    initChainGeometry();

    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", handleChainResize);
    } else {
      window.addEventListener("resize", handleChainResize);
    }

    chainCanvas.addEventListener("pointermove", (e) => {
      if (!chainActive || chainHiding) return;
      if (!chainState.dragging) {
        const hoverIdx = findGrabNode(e.clientX, e.clientY);
        chainCanvas.style.cursor = hoverIdx >= 0 ? "grab" : "default";
        return;
      }
      if (e.pointerId !== chainState.pointerId) return;
      chainState.prevPtrX = chainState.ptrX;
      chainState.prevPtrY = chainState.ptrY;
      chainState.ptrX = e.clientX;
      chainState.ptrY = e.clientY;
      chainState.lastPtrTime = performance.now();
    });

    chainCanvas.addEventListener("pointerdown", (e) => {
      if (!chainActive || chainHiding || lightActivated || chainState.pullArmed) return;
      const hitIdx = findGrabNode(e.clientX, e.clientY);
      if (hitIdx < 0) return;

      const hitNode = chainState.nodes[hitIdx];
      chainState.dragging = true;
      chainState.pointerId = e.pointerId;
      chainState.grabIdx = hitIdx;
      chainState.grabOffX = e.clientX - hitNode.x;
      chainState.grabOffY = e.clientY - hitNode.y;
      chainState.ptrX = e.clientX;
      chainState.ptrY = e.clientY;
      chainState.prevPtrX = e.clientX;
      chainState.prevPtrY = e.clientY;
      chainState.lastPtrTime = performance.now();
      chainCanvas.style.cursor = "grabbing";
      try { chainCanvas.setPointerCapture(e.pointerId); } catch (_) {}
    });

    const endChainPull = (e) => {
      if (!chainState.dragging || e.pointerId !== chainState.pointerId) return;
      const idx = chainState.grabIdx;
      const node = chainState.nodes[idx];
      const throwVx = Math.max(-22, Math.min(22, (chainState.ptrX - chainState.prevPtrX) * 0.7));
      const throwVy = Math.max(-18, Math.min(18, (chainState.ptrY - chainState.prevPtrY) * 0.45));

      if (!lightActivated && !chainState.pullArmed && chainState.housingPull < 6 && Math.abs(throwVx) < 1) {
        node.px = node.x - (Math.random() > 0.5 ? 1 : -1) * 4.5;
      } else if (node) {
        node.px = node.x - throwVx;
        node.py = node.y - throwVy;
      }

      if (chainState.pullArmed) {
        const restDist = idx * chainState.segLen;
        const targetX = chainState.ptrX - chainState.grabOffX;
        const targetY = chainState.ptrY - chainState.grabOffY;
        const dx = targetX - chainState.anchorX;
        const dy = Math.max(6, targetY - BASE_SOCKET_Y);
        const radialExcess = Math.hypot(dx, dy) - restDist;
        const currentTarget = radialExcess > 0 ? Math.min(MAX_PULL, radialExcess * 0.92) : 0;
        if (currentTarget < CLICK_THRESHOLD - 2) {
          chainState.pullArmed = false;
        }
      }

      chainState.dragging = false;
      chainState.pointerId = null;
      chainState.grabIdx = -1;
      chainCanvas.style.cursor = "default";
      try { chainCanvas.releasePointerCapture(e.pointerId); } catch (_) {}

      if (chainState.pullArmed && !lightActivated) {
        chainState.releasePull = Math.max(chainState.housingPull, 1);
        chainState.zipPhase = "anticipate";
        chainState.zipTime = 0;
        chainState.zipOffsetY = 0;
        chainState.zipStretch = 1;
        chainState.zipCanopyY = 0;
        chainState.zipCanopyScaleX = 1;
        chainState.zipCanopyScaleY = 1;
        chainState.zipStartNodes = chainState.nodes.map((n) => ({ x: n.x, y: n.y }));
        chainState.zipStartAnchorX = chainState.anchorX;
        chainState.zipStartAngle = chainState.smoothFobAngle;
        chainCanvas.style.pointerEvents = "none";
        vibe(14);
      }
    };

    chainCanvas.addEventListener("pointerup", endChainPull);
    chainCanvas.addEventListener("pointercancel", endChainPull);

    chainLastTs = performance.now();
    chainRafId = requestAnimationFrame(stepLightChain);
  }

  function stopLightChain() {
    chainActive = false;
    if (chainFadeTimer) {
      clearTimeout(chainFadeTimer);
      chainFadeTimer = null;
    }
    if (chainRafId) {
      cancelAnimationFrame(chainRafId);
      chainRafId = null;
    }
    if (window.visualViewport) {
      window.visualViewport.removeEventListener("resize", handleChainResize);
    } else {
      window.removeEventListener("resize", handleChainResize);
    }
    if (chainCtx) {
      chainCtx.clearRect(0, 0, chainW, chainH);
    }
  }

  function ensureChainRunning() {
    if (!chainActive && !lightActivated) {
      startChain();
    }
  }

  function stopAll() {
    loginPhysicsActive = false;
    if (loginRafId) {
      cancelAnimationFrame(loginRafId);
      loginRafId = null;
    }
    fxParticles.length = 0;
    if (fxCtx) {
      fxCtx.clearRect(0, 0, fxCanvasW, fxCanvasH);
    }
    if (window.visualViewport) {
      window.visualViewport.removeEventListener("resize", handleLoginViewportResize);
    } else {
      window.removeEventListener("resize", handleLoginViewportResize);
    }
    stopLightChain();
  }

  return {
    startPhysics,
    startChain,
    ensureChainRunning,
    stopAll,
    isUnlocked: () => loginUnlocked
  };
}
