import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getDatabase, ref, push, set, update, get,
  onValue, onDisconnect, serverTimestamp, query, orderByKey, limitToLast, endBefore, startAt, endAt
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { getMessaging, getToken } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging.js";

// ====== 1. PASTE YOUR CONFIG HERE ======
const firebaseConfig = {
  apiKey: "AIzaSyBzABYwXXnnRXejpLxnKkSrKd-cS3uAERY",
  authDomain: "chat4two-1e7cc.firebaseapp.com",
  databaseURL: "https://chat4two-1e7cc-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "chat4two-1e7cc",
  storageBucket: "chat4two-1e7cc.firebasestorage.app",
  messagingSenderId: "265330573704",
  appId: "1:265330573704:web:6df3b692c2c33a9dfefa3d"
};
const VAPID_KEY = "BGz_9IPVpWhqS5T7kXtxho2wZQ5bQhI-sze-t-wMs4TJfLrMReds-Gbm5pomEOPmNvLZfY9mNYwCKnQe99M217E";
const WORKER_URL = "https://chat-push.abhishekbosegd.workers.dev/";
// =======================================

const USERS = {
  abhi: { name: "Abhi", color: "#5865f2" },
  pratishtha: { name: "Pratishtha", color: "#0d9488" }
};
function getDisplayName(userKey) {
  const custom = typeof nicknames[userKey] === "string" ? nicknames[userKey].trim() : "";
  return custom || USERS[userKey]?.name || userKey;
}
const QUICK_EMOJIS = ["👍", "❤️", "😂", "😮", "😢"];
const LIVE_DATE_BUCKETS = 3;
const OLDER_DATE_BUCKETS = 2;
const SEARCH_DEBOUNCE_MS = 1000;
const SEARCH_PAGE_SIZE = 25;
const FILTER_SENTINEL = "\u200B"; // Enables single-backspace atomic tag deletion on desktop & mobile keyboards

const app = initializeApp(firebaseConfig);
const db = getDatabase(app);
let serverTimeOffset = 0;
onValue(ref(db, ".info/serverTimeOffset"), (snap) => {
  serverTimeOffset = snap.val() || 0;
});

function getServerNow() {
  return Date.now() + serverTimeOffset;
}
let messaging = null;
try { messaging = getMessaging(app); } catch (_) {}

// State
let me = localStorage.getItem("c4t_user") || "";
let roomPin = localStorage.getItem("c4t_pin") || "";
let partner = me === "abhi" ? "pratishtha" : "abhi";
let partnerPresence = {};
let partnerToken = null;
let avatars = {};
let nicknames = {};
let unreadCutoffTs = null;
let latestMsgTs = 0;
let selectedMsgId = null;
let replyingTo = null;
let editingMsgId = null;
let pendingImageBase64 = null;
let typingTimeout = null;
let isPinnedToBottom = true;
let ignoreScrollUnpinUntil = 0;
let lastMessagesHeight = 0;
let scrolledUpNewCount = 0;
let isSendingImage = false;
let restingViewportHeight = window.visualViewport ? window.visualViewport.height : window.innerHeight;
let lastViewportWidth = window.innerWidth;
let softKeyboardWasOpen = false;

function getViewportHeight() {
  return window.visualViewport ? window.visualViewport.height : window.innerHeight;
}

function isSoftKeyboardOpen() {
  const curH = getViewportHeight();
  const curW = window.innerWidth;
  if (Math.abs(curW - lastViewportWidth) > 50) {
    lastViewportWidth = curW;
    restingViewportHeight = curH;
  } else if (curH > restingViewportHeight) {
    restingViewportHeight = curH;
  }
  return restingViewportHeight - curH > 120;
}

function syncKeyboardState() {
  const openNow = isSoftKeyboardOpen();
  // Blur msgInput when the user hides the mobile keyboard (Back / Down button)
  // so tapping messages later never mistakes it for an open keyboard
  if (softKeyboardWasOpen && !openNow && document.activeElement === msgInput) {
    msgInput.blur();
  }
  softKeyboardWasOpen = openNow;
}

// Pagination, Message Store & Incremental DOM Registry
const allMsgs = new Map();
const rowNodes = new Map();
const dateNodes = new Map();
const watchedOlderFolders = new Set();
let oldestLoadedDateKey = null;
let isLoadingHistory = false;
let hasMoreHistory = true;
let initialLoadDone = false;

// Search Index Cache & Debounce
const searchCorpus = new Map();
let searchIndexFetched = false;
let isFetchingSearch = false;
let searchDebounceTimer = null;
let searchFilterMode = "none"; // "none" | "from-pending" | "from-user"
let searchFilterUser = null;   // null | "abhi" | "pratishtha"
let currentSearchMatches = [];
let currentSearchTerms = [];
let currentSearchRawQuery = "";
let currentSearchPage = 1;

// DOM Elements
const loginScreen = document.getElementById("login-screen");
const appScreen = document.getElementById("app-screen");
const pinInput = document.getElementById("pin-input");
const loginBtn = document.getElementById("login-btn");
const loginError = document.getElementById("login-error");
const loginCard = document.getElementById("login-card");
const fxLayer = document.getElementById("fx-layer");
const cardShadowEl = document.getElementById("card-shadow-tight");
const lightDarkness = document.getElementById("light-darkness");
const chainCanvas = document.getElementById("chain-canvas");
const pinFreezeWrap = document.getElementById("pin-freeze-wrap");
const pinMaskDisplay = document.getElementById("pin-mask-display");
const nailLeftEl = loginCard.querySelector(".nail-left");
const nailRightEl = loginCard.querySelector(".nail-right");
const messagesContainer = document.getElementById("messages-container");
const msgInput = document.getElementById("msg-input");
const avatarInput = document.getElementById("avatar-input");
const scrollBottomBtn = document.getElementById("scroll-bottom-btn");
const newMsgsPill = document.getElementById("new-msgs-pill");
const newMsgsPillText = document.getElementById("new-msgs-pill-text");
const dropOverlay = document.getElementById("drop-overlay");
const imagePreviewStatus = document.getElementById("image-preview-status");
const imgBtn = document.getElementById("img-btn");
const imageCancelBtn = document.getElementById("image-cancel");
const sendBtn = document.getElementById("send-btn");
const partnerNicknameBtn = document.getElementById("partner-nickname-btn");
const nicknameModal = document.getElementById("nickname-modal");
const nicknameModalSub = document.getElementById("nickname-modal-sub");
const nicknameInput = document.getElementById("nickname-input");
const nicknameError = document.getElementById("nickname-error");
const nicknameResetBtn = document.getElementById("nickname-reset-btn");
const nicknameCancelBtn = document.getElementById("nickname-cancel-btn");
const nicknameSaveBtn = document.getElementById("nickname-save-btn");

// Search DOM Elements
const searchScreen = document.getElementById("search-screen");
const openSearchBtn = document.getElementById("open-search-btn");
const closeSearchBtn = document.getElementById("close-search-btn");
const searchInputBox = document.getElementById("search-input-box");
const searchInput = document.getElementById("search-input");
const searchClearBtn = document.getElementById("search-clear-btn");
const searchMeta = document.getElementById("search-meta");
const searchResults = document.getElementById("search-results");
const searchFilterTag = document.getElementById("search-filter-tag");
const searchFilterBtn = document.getElementById("search-filter-btn");
const searchFilterMenu = document.getElementById("search-filter-menu");
const searchUserDropdown = document.getElementById("search-user-dropdown");
const searchUserList = document.getElementById("search-user-list");
const searchPagination = document.getElementById("search-pagination");

// Persistent structural nodes inside messagesContainer
const historyStatusEl = document.createElement("div");
historyStatusEl.className = "history-status hidden";

const unreadDividerEl = document.createElement("div");
unreadDividerEl.className = "unread-divider";
unreadDividerEl.innerHTML = "<span>NEW MESSAGES</span>";

const seenTagEl = document.createElement("div");
seenTagEl.className = "seen-tag hidden";
seenTagEl.textContent = "Seen";

messagesContainer.appendChild(historyStatusEl);
messagesContainer.appendChild(seenTagEl);

const isStandaloneApp = () =>
  window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
const isHoverDevice = () =>
  window.matchMedia("(hover: hover) and (pointer: fine)").matches;

// Service Worker Registration & Auto-Update
if ("serviceWorker" in navigator) {
  let refreshing = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!refreshing) {
      refreshing = true;
      window.location.reload();
    }
  });

  navigator.serviceWorker
    .register("./sw.js", { updateViaCache: "none" })
    .then((reg) => {
      reg.update();
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") reg.update();
      });
    })
    .catch(() => {});
}

// Login UI Handlers
document.querySelectorAll(".user-btn").forEach((btn) => {
  if (me && btn.dataset.user === me) btn.classList.add("active");
  else btn.classList.remove("active");

  btn.addEventListener("click", () => {
    document.querySelectorAll(".user-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    me = btn.dataset.user;
    if (loginError.textContent === "Choose your profile first.") {
      loginError.textContent = "";
    }
  });
});

async function verifyAndEnter(user, pin) {
  if (user !== "abhi" && user !== "pratishtha") {
    loginError.textContent = "Choose your profile first.";
    return;
  }
  if (!pin) {
    loginError.textContent = "Enter the PIN.";
    return;
  }
  // ...rest of verifyAndEnter stays identical...

  loginBtn.disabled = true;
  loginBtn.textContent = "Checking...";
  loginError.textContent = "";

  try {
    await get(ref(db, `chats/${pin}/pinned`));
    me = user;
    roomPin = pin;
    localStorage.setItem("c4t_user", me);
    localStorage.setItem("c4t_pin", roomPin);
    await startChat();
  } catch (_) {
    localStorage.removeItem("c4t_pin");
    document.documentElement.classList.remove("has-session");
    if (!chainActive && !lightActivated) setupLightChain();
    loginError.textContent = "Incorrect PIN.";
  } finally {
    if (loginUnlocked) loginBtn.disabled = false;
    loginBtn.textContent = "Enter";
  }
}

loginBtn.addEventListener("click", () => {
  if (!loginUnlocked) return;
  verifyAndEnter(me, pinInput.value.trim());
});

pinInput.addEventListener("keydown", (e) => {
  if (!loginUnlocked) return;
  if (e.key === "Enter") verifyAndEnter(me, pinInput.value.trim());
});

function syncPinMask() {
  if (!pinMaskDisplay) return;
  const len = pinInput.value.length;
  if (len > 0) {
    pinMaskDisplay.textContent = "•".repeat(len);
    pinMaskDisplay.classList.remove("is-placeholder");
  } else {
    pinMaskDisplay.textContent = "••••";
    pinMaskDisplay.classList.add("is-placeholder");
  }
}

pinInput.addEventListener("input", syncPinMask);
pinInput.addEventListener("keyup", syncPinMask);
pinInput.addEventListener("change", syncPinMask);
syncPinMask();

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

  // Draw canvas shards & snapped nails (zero DOM thrashing)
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

    // Side wall collisions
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

    // Ceiling clamp
    if (cardPhys.cy <= colHH) {
      cardPhys.cy = colHH;
      if (cardPhys.vy < 0) {
        cardPhys.vy = -cardPhys.vy * 0.35;
        cardPhys.vx *= 0.88;
        cardPhys.omega *= 0.55;
      }
    }

    // Floor collision with smooth glide and damped tilt settle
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

function setupLoginPhysics() {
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
// Cartoon snap-up durations (5% slower)
const ZIP_ANTICIPATE_DUR = 0.084;  // was 0.08
const ZIP_UP_DUR = 0.2625;         // was 0.25
const ZIP_BONK_DUR = 0.1365;       // was 0.13
const ZIP_POP_DUR = 0.147;         // was 0.14
const ZIP_CANOPY_DUR = ZIP_BONK_DUR + ZIP_POP_DUR; // 0.2835 (was 0.27)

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
    // 3-beat cartoon snap-up: anticipate -> zip straight into canopy -> bonk & pop off-screen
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

      // Illuminate roughly halfway up the zip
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

  // Clip cord, bulb, halo, and speed lines right at the canopy eyelet so they zip inside it
  if (chainState.zipPhase !== "canopy") {
    chainCtx.save();
    chainCtx.beginPath();
    chainCtx.rect(0, 6 + chainState.zipCanopyY, chainW, chainH);
    chainCtx.clip();

    // Cartoon vertical speed lines trailing behind the zipping bulb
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
    chainCtx.restore(); // end canopy clip
  }

  // Comic radial pop ticks as the bulb slams inside the canopy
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

  // 3. Brushed satin-brass ceiling canopy (squashes on impact, then zips off the top edge)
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

function setupLightChain() {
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

if (!(roomPin && (me === "abhi" || me === "pratishtha"))) {
  setupLightChain();
}

function stopLoginPhysics() {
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

setupLoginPhysics();

if (roomPin && (me === "abhi" || me === "pratishtha")) {
  verifyAndEnter(me, roomPin);
}

async function startChat() {
  partner = me === "abhi" ? "pratishtha" : "abhi";
  loginScreen.classList.add("hidden");
  document.documentElement.classList.remove("has-session");
  stopLoginPhysics();
  appScreen.classList.remove("hidden");
  document.getElementById("partner-name").textContent = USERS[partner].name;
  document.getElementById("typing-text").textContent = `${USERS[partner].name} is typing...`;

  await setupPresence();
  setupAvatars();
  setupNicknames();
  setupMessagesStream();
  setupSearch();

  if (isStandaloneApp()) {
    setupPushNotifications();
  }
}

const PRESENCE_HEARTBEAT_MS = 25000;
const PRESENCE_STALE_MS = 75000;

function isPartnerActuallyOnline(p = partnerPresence) {
  if (!p || p.online !== true) return false;
  if (typeof p.lastSeen === "number" && getServerNow() - p.lastSeen > PRESENCE_STALE_MS) {
    return false;
  }
  return true;
}

// 1. Live Presence, Typing & Last Seen
async function setupPresence() {
  const myPresenceRef = ref(db, `chats/${roomPin}/presence/${me}`);
  const partnerPresenceRef = ref(db, `chats/${roomPin}/presence/${partner}`);
  const connectedRef = ref(db, ".info/connected");

  let isConnected = false;
  let myOnline = false;
  let heartbeatTimer = null;
  let presenceSeq = 0;

  // On desktop, require window focus so a background tab doesn't hijack mobile offline status
  const isActivelyViewing = () =>
    document.visibilityState === "visible" && (!isHoverDevice() || document.hasFocus());

  try {
    const initialSnap = await get(myPresenceRef);
    unreadCutoffTs = initialSnap.val()?.lastReadTs || 0;
  } catch (_) {
    unreadCutoffTs = 0;
  }

  const stopHeartbeat = () => {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  };

  const goOnline = async () => {
    if (!isConnected || !isActivelyViewing()) return;
    const seq = ++presenceSeq;
    try {
      // Arm onDisconnect BEFORE marking online so abrupt drops are always covered
      await onDisconnect(myPresenceRef).update({
        online: false,
        typing: false,
        lastSeen: serverTimestamp()
      });
      if (seq !== presenceSeq || !isConnected || !isActivelyViewing()) return;

      await update(myPresenceRef, {
        online: true,
        typing: false,
        lastSeen: serverTimestamp()
      });
      if (seq !== presenceSeq) return;

      myOnline = true;
      markAsRead();

      stopHeartbeat();
      heartbeatTimer = setInterval(() => {
        if (isConnected && myOnline && isActivelyViewing()) {
          update(myPresenceRef, { lastSeen: serverTimestamp() }).catch(() => {});
        }
      }, PRESENCE_HEARTBEAT_MS);
    } catch (_) {}
  };

  const goOfflineClean = (recordUnreadCutoff = false) => {
    presenceSeq += 1;
    stopHeartbeat();

    if (recordUnreadCutoff && unreadCutoffTs === null && latestMsgTs > 0) {
      unreadCutoffTs = latestMsgTs;
    }

    // Cancel onDisconnect so OS killing the background socket later won't overwrite lastSeen
    onDisconnect(myPresenceRef).cancel().catch(() => {});

    // Only write lastSeen if we were actually online (prevents background reconnect glitches)
    if (myOnline) {
      myOnline = false;
      update(myPresenceRef, {
        online: false,
        typing: false,
        lastSeen: serverTimestamp()
      }).catch(() => {});
    }
  };

  onValue(connectedRef, (snap) => {
    isConnected = snap.val() === true;
    if (!isConnected) {
      stopHeartbeat();
      return;
    }

    if (isActivelyViewing()) {
      goOnline();
    } else {
      // Connected while hidden: never bump lastSeen; just disarm onDisconnect
      onDisconnect(myPresenceRef).cancel().catch(() => {});
      if (myOnline) goOfflineClean(false);
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      if (isActivelyViewing()) goOnline();
    } else {
      goOfflineClean(true);
    }
  });

  window.addEventListener("pagehide", () => {
    goOfflineClean(false);
  });

  window.addEventListener("focus", () => {
    if (isActivelyViewing()) goOnline();
  });

  // On desktop, going unfocused marks offline cleanly so a background window won't stick online
  window.addEventListener("blur", () => {
    if (isHoverDevice()) goOfflineClean(false);
  });

  // Self-heal only when this device is actively being viewed
  onValue(myPresenceRef, (snap) => {
    const val = snap.val();
    if (isConnected && isActivelyViewing() && (!val || val.online !== true)) {
      goOnline();
    }
  });

  const renderPartnerStatus = () => {
    const dot = document.getElementById("status-dot");
    const statusText = document.getElementById("partner-status");
    const typingBar = document.getElementById("typing-indicator");
    const onlineNow = isPartnerActuallyOnline(partnerPresence);

    if (onlineNow) {
      dot.className = "dot online";
      statusText.textContent = "Online";
    } else {
      dot.className = "dot offline";
      statusText.textContent = partnerPresence.lastSeen
        ? `Last seen ${formatTime(partnerPresence.lastSeen)}`
        : "Offline";
    }

    if (partnerPresence.typing && onlineNow) {
      typingBar.classList.remove("hidden");
    } else {
      typingBar.classList.add("hidden");
    }

    updateSeenTag();
  };

  onValue(partnerPresenceRef, (snap) => {
    partnerPresence = snap.val() || {};
    renderPartnerStatus();
  });

  // Re-evaluate staleness & midnight date rollovers every 15s
  setInterval(renderPartnerStatus, 15000);

  onValue(ref(db, `chats/${roomPin}/tokens/${partner}`), (snap) => {
    partnerToken = snap.val();
  });
}

// Profile Pictures Sync & Upload
function setupAvatars() {
  onValue(ref(db, `chats/${roomPin}/avatars`), (snap) => {
    avatars = snap.val() || {};
    renderMessages();
    if (!searchUserDropdown.classList.contains("hidden")) {
      renderSearchUserOptions();
    }
    if (searchScreen.classList.contains("open") && getSearchQueryText().trim() && !searchDebounceTimer) {
      runSearch();
    }
  });

  avatarInput.addEventListener("change", (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const img = new Image();
      img.onload = () => {
        const size = 160;
        const minSide = Math.min(img.width, img.height);
        const sx = (img.width - minSide) / 2;
        const sy = (img.height - minSide) / 2;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        canvas.getContext("2d").drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
        const base64Avatar = canvas.toDataURL("image/jpeg", 0.82);
        set(ref(db, `chats/${roomPin}/avatars/${me}`), base64Avatar);
      };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
    avatarInput.value = "";
  });
}

// Live Nicknames Sync & Partner Nickname Editor (each user sets the other's nickname)
function setupNicknames() {
  onValue(ref(db, `chats/${roomPin}/nicknames`), (snap) => {
    nicknames = snap.val() || {};

    // Keep topbar title as real name; update in-chat typing bar, reply bar, messages & search
    document.getElementById("typing-text").textContent = `${getDisplayName(partner)} is typing...`;
    if (replyingTo) {
      document.getElementById("context-label").textContent = `Replying to ${getDisplayName(replyingTo.sender)}`;
    }

    renderMessages();

    if (!searchUserDropdown.classList.contains("hidden")) {
      renderSearchUserOptions();
    }
    if (searchFilterMode === "from-user") {
      updateSearchFilterTagUI();
    }
    if (searchScreen.classList.contains("open")) {
      if (getSearchQueryText().trim() && !searchDebounceTimer) {
        runSearch();
      } else if (!getSearchQueryText().trim() && searchFilterUser) {
        resetSearchResultsUI();
      }
    }
  });

  const openNicknameModal = () => {
    setSelectedRow(null);
    const currentNick = typeof nicknames[partner] === "string" ? nicknames[partner].trim() : "";
    nicknameModalSub.textContent = `Change how ${USERS[partner].name} appears in chat`;
    nicknameInput.value = currentNick;
    nicknameInput.placeholder = USERS[partner].name;
    nicknameError.textContent = "";
    nicknameResetBtn.classList.toggle("hidden", !currentNick);
    nicknameModal.classList.remove("hidden");
    nicknameModal.setAttribute("aria-hidden", "false");
    setTimeout(() => {
      nicknameInput.focus();
      nicknameInput.select();
    }, 40);
  };

  const closeNicknameModal = () => {
    nicknameModal.classList.add("hidden");
    nicknameModal.setAttribute("aria-hidden", "true");
    nicknameInput.blur();
  };

  const savePartnerNickname = async (nextRaw) => {
    const trimmed = nextRaw.trim().slice(0, 32);
    // Clearing the field or typing their real name resets the nickname back to default
    const valueToStore = !trimmed || trimmed === USERS[partner].name ? null : trimmed;

    nicknameSaveBtn.disabled = true;
    nicknameError.textContent = "";
    try {
      await set(ref(db, `chats/${roomPin}/nicknames/${partner}`), valueToStore);
      closeNicknameModal();
    } catch (_) {
      nicknameError.textContent = "Could not save nickname.";
    } finally {
      nicknameSaveBtn.disabled = false;
    }
  };

  partnerNicknameBtn.addEventListener("click", openNicknameModal);
  nicknameCancelBtn.addEventListener("click", closeNicknameModal);
  nicknameSaveBtn.addEventListener("click", () => savePartnerNickname(nicknameInput.value));
  nicknameResetBtn.addEventListener("click", () => savePartnerNickname(""));

  nicknameModal.addEventListener("click", (e) => {
    if (e.target === nicknameModal) closeNicknameModal();
  });

  nicknameInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      savePartnerNickname(nicknameInput.value);
    } else if (e.key === "Escape") {
      closeNicknameModal();
    }
  });
}

function markAsRead() {
  if (document.visibilityState === "visible" && latestMsgTs > 0) {
    update(ref(db, `chats/${roomPin}/presence/${me}`), { lastReadTs: latestMsgTs });
  }
}

function isNearBottom() {
  return messagesContainer.scrollHeight - messagesContainer.scrollTop - messagesContainer.clientHeight < 140;
}

// Snaps directly to bottom and protects pin state across programmatic scrolls/resizes
function snapToBottom(smooth = false) {
  isPinnedToBottom = true;
  ignoreScrollUnpinUntil = performance.now() + (smooth ? 420 : 120);
  if (smooth) {
    messagesContainer.scrollTo({ top: messagesContainer.scrollHeight, behavior: "smooth" });
  } else {
    messagesContainer.scrollTop = messagesContainer.scrollHeight;
  }
  clearScrolledUpNewCount();
  lastMessagesHeight = messagesContainer.clientHeight;
}

function clearScrolledUpNewCount() {
  if (scrolledUpNewCount === 0 && !newMsgsPill.classList.contains("visible")) return;
  scrolledUpNewCount = 0;
  newMsgsPill.classList.remove("visible");
}

function updateNewMsgsPill() {
  if (scrolledUpNewCount > 0 && !isPinnedToBottom) {
    const numLabel = scrolledUpNewCount > 99 ? "99+" : `${scrolledUpNewCount}+`;
    newMsgsPillText.textContent = `${numLabel} new messages`;
    newMsgsPill.classList.add("visible");
    scrollBottomBtn.classList.remove("visible");
  } else {
    newMsgsPill.classList.remove("visible");
  }
}

function updateScrollBottomBtn() {
  // Keep the new-messages pill centered without colliding with the plain scroll button
  if (scrolledUpNewCount > 0 && !isPinnedToBottom) {
    scrollBottomBtn.classList.remove("visible");
    return;
  }

  const msgs = getSortedMessages();
  if (msgs.length === 0) {
    scrollBottomBtn.classList.remove("visible");
    return;
  }

  const distanceFromBottom =
    messagesContainer.scrollHeight - messagesContainer.scrollTop - messagesContainer.clientHeight;
  const viewportBottom = messagesContainer.scrollTop + messagesContainer.clientHeight;

  let lo = 0;
  let hi = msgs.length - 1;
  let lastVisibleIdx = -1;

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const node = rowNodes.get(msgs[mid].id);
    if (!node) break;
    if (node.offsetTop < viewportBottom) {
      lastVisibleIdx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  const messagesBelow = lastVisibleIdx >= 0 ? (msgs.length - 1 - lastVisibleIdx) : 0;
  const shouldShow = messagesBelow >= 100 || distanceFromBottom >= 4800;
  scrollBottomBtn.classList.toggle("visible", shouldShow);
}

function dismissUnreadBar() {
  if (unreadCutoffTs === null) return;

  unreadCutoffTs = null;
  if (unreadDividerEl.parentNode === messagesContainer) {
    unreadDividerEl.classList.add("dismissing");
    setTimeout(() => {
      unreadDividerEl.remove();
      unreadDividerEl.classList.remove("dismissing");
    }, 280);
  }
}

function ingestDateBucket(dateKey, bucketVal, addedIds = null) {
  const incomingIds = new Set();
  if (bucketVal && typeof bucketVal === "object") {
    for (const [msgId, msgData] of Object.entries(bucketVal)) {
      if (!msgData || typeof msgData !== "object") continue;
      incomingIds.add(msgId);
      if (!allMsgs.has(msgId) && addedIds) {
        addedIds.add(msgId);
      }
      const record = { id: msgId, _dateKey: dateKey, ...msgData };
      allMsgs.set(msgId, record);
      searchCorpus.set(msgId, record);
    }
  }

  for (const [existingId, existingMsg] of allMsgs.entries()) {
    if (existingMsg._dateKey === dateKey && !incomingIds.has(existingId)) {
      allMsgs.delete(existingId);
      searchCorpus.delete(existingId);
    }
  }
}

function watchOlderDateFolder(dateKey) {
  if (watchedOlderFolders.has(dateKey)) return;
  watchedOlderFolders.add(dateKey);

  onValue(ref(db, `chats/${roomPin}/messages/${dateKey}`), (snap) => {
    ingestDateBucket(dateKey, snap.val());
    renderMessages();
  });
}

// 2. Date-Bucketed Messages Stream, Sticky Bottom & Sequential Scroll History
function setupMessagesStream() {
  const msgsRef = ref(db, `chats/${roomPin}/messages`);
  const liveQuery = query(msgsRef, orderByKey(), limitToLast(LIVE_DATE_BUCKETS));

  onValue(liveQuery, (snap) => {
    if (!initialLoadDone && snap.size < LIVE_DATE_BUCKETS) {
      hasMoreHistory = false;
    }

    const addedIds = new Set();
    const bucketKeys = [];

    snap.forEach((dateChild) => {
      const dateKey = dateChild.key;
      bucketKeys.push(dateKey);
      ingestDateBucket(dateKey, dateChild.val(), initialLoadDone ? addedIds : null);
    });

    if (bucketKeys.length > 0) {
      const earliestInLive = bucketKeys[0];
      if (!oldestLoadedDateKey || earliestInLive < oldestLoadedDateKey) {
        oldestLoadedDateKey = earliestInLive;
      }
    }

    const sorted = getSortedMessages();
    if (sorted.length > 0) {
      latestMsgTs = sorted[sorted.length - 1].ts || Date.now();
      markAsRead();
    }

    let addedOwnMsg = false;
    let addedPartnerCount = 0;
    if (initialLoadDone && addedIds.size > 0) {
      for (const id of addedIds) {
        const m = allMsgs.get(id);
        if (!m) continue;
        if (m.sender === me) addedOwnMsg = true;
        else addedPartnerCount += 1;
      }
    }

    const wasPinned = !initialLoadDone || isPinnedToBottom || isNearBottom();
    if (addedPartnerCount > 0 && !wasPinned && !addedOwnMsg) {
      scrolledUpNewCount += addedPartnerCount;
    }

    renderMessages({
      forceBottom: !initialLoadDone || addedOwnMsg,
      smoothScroll: initialLoadDone && addedIds.size > 0 && !addedOwnMsg,
      addedIds
    });
    updateNewMsgsPill();

    if (searchScreen.classList.contains("open") && getSearchQueryText().trim() && !searchDebounceTimer) {
      runSearch();
    }
    initialLoadDone = true;
  });

  // Release programmatic scroll lock immediately if user manually scrolls
  const releaseManualScroll = () => { ignoreScrollUnpinUntil = 0; };
  messagesContainer.addEventListener("touchstart", releaseManualScroll, { passive: true });
  messagesContainer.addEventListener("wheel", releaseManualScroll, { passive: true });

  messagesContainer.addEventListener("scroll", () => {
    // If container height changed (e.g. mobile keyboard opening), preserve bottom pin
    const curHeight = messagesContainer.clientHeight;
    if (curHeight !== lastMessagesHeight) {
      lastMessagesHeight = curHeight;
      if (isPinnedToBottom) {
        snapToBottom(false);
        return;
      }
    }

    if (performance.now() >= ignoreScrollUnpinUntil) {
      isPinnedToBottom = isNearBottom();
    }

    if (isPinnedToBottom) {
      clearScrolledUpNewCount();
    }

    if (messagesContainer.scrollTop <= 60 && !isLoadingHistory && hasMoreHistory) {
      loadOlderMessages();
    }
    updateScrollBottomBtn();
  });

  // Keep pinned to bottom when mobile keyboard opens, typing bar shows, or composer grows
  const keepBottomOnResize = () => {
    syncKeyboardState();
    lastMessagesHeight = messagesContainer.clientHeight;
    if (isPinnedToBottom) {
      snapToBottom(false);
    }
  };

  if (typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(keepBottomOnResize);
    ro.observe(messagesContainer);
  }
  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", keepBottomOnResize);
  }
  window.addEventListener("resize", keepBottomOnResize);

  msgInput.addEventListener("focus", () => {
    if (!isPinnedToBottom) return;
    requestAnimationFrame(() => snapToBottom(false));
    setTimeout(() => { if (isPinnedToBottom) snapToBottom(false); }, 140);
    setTimeout(() => { if (isPinnedToBottom) snapToBottom(false); }, 320);
  });

  scrollBottomBtn.addEventListener("click", () => {
    scrollBottomBtn.classList.remove("visible");
    snapToBottom(true);
  });

  newMsgsPill.addEventListener("click", () => {
    snapToBottom(true);
  });
}

async function loadOlderMessages() {
  if (!oldestLoadedDateKey) return;

  isLoadingHistory = true;
  updateHistoryStatus(allMsgs.size);

  const prevScrollHeight = messagesContainer.scrollHeight;
  const prevScrollTop = messagesContainer.scrollTop;

  try {
    const msgsRef = ref(db, `chats/${roomPin}/messages`);
    const olderQuery = query(msgsRef, orderByKey(), endBefore(oldestLoadedDateKey), limitToLast(OLDER_DATE_BUCKETS));
    const snap = await get(olderQuery);

    if (snap.size < OLDER_DATE_BUCKETS) {
      hasMoreHistory = false;
    }

    const fetchedKeys = [];
    snap.forEach((dateChild) => {
      const dateKey = dateChild.key;
      fetchedKeys.push(dateKey);
      ingestDateBucket(dateKey, dateChild.val());
      watchOlderDateFolder(dateKey);
    });

    if (fetchedKeys.length > 0) {
      oldestLoadedDateKey = fetchedKeys[0];
    }

    isLoadingHistory = false;
    renderMessages({ preserveScroll: true, prevScrollHeight, prevScrollTop });
  } catch (_) {
    isLoadingHistory = false;
    updateHistoryStatus(allMsgs.size);
  }
}

async function ensureDateBucketLoaded(targetDateKey, renderOpts = {}) {
  if (!targetDateKey || (oldestLoadedDateKey && targetDateKey >= oldestLoadedDateKey)) {
    return;
  }

  try {
    const msgsRef = ref(db, `chats/${roomPin}/messages`);
    const rangeQuery = query(
      msgsRef,
      orderByKey(),
      startAt(targetDateKey),
      endAt(oldestLoadedDateKey)
    );
    const snap = await get(rangeQuery);
    const fetchedKeys = [];

    snap.forEach((dateChild) => {
      const dateKey = dateChild.key;
      fetchedKeys.push(dateKey);
      ingestDateBucket(dateKey, dateChild.val());
      watchOlderDateFolder(dateKey);
    });

    if (fetchedKeys.length > 0 && fetchedKeys[0] < oldestLoadedDateKey) {
      oldestLoadedDateKey = fetchedKeys[0];
    }
    renderMessages(renderOpts);
  } catch (_) {}
}

let isJumpingToReply = false;

const JUMP_SCROLL_MS = 813; // 7% slower than 760ms
const JUMP_FLASH_MS = 1748; // 7.5% shorter than 1890ms

// Re-triggers the highlight flash even if the same target is clicked twice
function flashMessageRow(targetRow) {
  targetRow.classList.remove("jump-flash");
  void targetRow.offsetWidth;
  targetRow.classList.add("jump-flash");
  clearTimeout(targetRow._flashTimer);
  targetRow._flashTimer = setTimeout(() => {
    targetRow.classList.remove("jump-flash");
  }, JUMP_FLASH_MS);
}

// Jumps to a replied-to message, fetching older date buckets if needed
async function jumpToMessage(targetId, replyRowEl = null) {
  if (!targetId) return;

  // Fast path: message is already rendered in the DOM
  let targetRow = rowNodes.get(targetId);
  if (targetRow) {
    smoothScrollToRow(targetRow);
    flashMessageRow(targetRow);
    return;
  }

  if (isJumpingToReply || isLoadingHistory) return;
  isJumpingToReply = true;
  isLoadingHistory = true;
  updateHistoryStatus(allMsgs.size);
  if (replyRowEl) replyRowEl.classList.add("jumping");

  try {
    // Use known date folder if search already indexed this message
    const cachedMsg = searchCorpus.get(targetId);
    if (cachedMsg && cachedMsg._dateKey) {
      const prevScrollHeight = messagesContainer.scrollHeight;
      const prevScrollTop = messagesContainer.scrollTop;
      await ensureDateBucketLoaded(cachedMsg._dateKey, {
        preserveScroll: true,
        prevScrollHeight,
        prevScrollTop
      });
    } else {
      // Otherwise walk backward in 5-day batches until found or history ends
      const batchSize = 5;
      while (!allMsgs.has(targetId) && hasMoreHistory && oldestLoadedDateKey) {
        const prevScrollHeight = messagesContainer.scrollHeight;
        const prevScrollTop = messagesContainer.scrollTop;
        const msgsRef = ref(db, `chats/${roomPin}/messages`);
        const olderQuery = query(
          msgsRef,
          orderByKey(),
          endBefore(oldestLoadedDateKey),
          limitToLast(batchSize)
        );
        const snap = await get(olderQuery);

        if (snap.size < batchSize) {
          hasMoreHistory = false;
        }
        if (snap.size === 0) break;

        const fetchedKeys = [];
        snap.forEach((dateChild) => {
          const dateKey = dateChild.key;
          fetchedKeys.push(dateKey);
          ingestDateBucket(dateKey, dateChild.val());
          watchOlderDateFolder(dateKey);
        });

        if (!fetchedKeys.length || fetchedKeys[0] >= oldestLoadedDateKey) {
          hasMoreHistory = false;
          break;
        }

        oldestLoadedDateKey = fetchedKeys[0];
        renderMessages({ preserveScroll: true, prevScrollHeight, prevScrollTop });
      }
    }

    targetRow = rowNodes.get(targetId);
    if (targetRow) {
      smoothScrollToRow(targetRow);
      flashMessageRow(targetRow);
    }
  } catch (_) {
  } finally {
    isJumpingToReply = false;
    isLoadingHistory = false;
    updateHistoryStatus(allMsgs.size);
    if (replyRowEl) replyRowEl.classList.remove("jumping");
  }
}

// Sort by authoritative server timestamp first; fall back to date folder + push ID on exact ties
function getSortedMessages() {
  return Array.from(allMsgs.values()).sort((a, b) => {
    const tsA = typeof a.ts === "number" ? a.ts : 0;
    const tsB = typeof b.ts === "number" ? b.ts : 0;
    if (tsA && tsB && tsA !== tsB) {
      return tsA - tsB;
    }
    if (a._dateKey !== b._dateKey) {
      return a._dateKey < b._dateKey ? -1 : 1;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

function getOrCreateDateDivider(dateKey, ts) {
  if (dateNodes.has(dateKey)) {
    return dateNodes.get(dateKey);
  }
  const el = document.createElement("div");
  el.className = "date-divider";
  el.innerHTML = `<span>${formatDateDivider(ts, dateKey)}</span>`;
  dateNodes.set(dateKey, el);
  return el;
}

function renderAvatarHtml(sender, interactive = true) {
  const userInfo = USERS[sender] || { name: sender, color: "#5865f2" };
  const isMe = interactive && sender === me;
  const mineClass = isMe ? "mine" : "";
  const titleAttr = isMe ? 'title="Tap to change profile picture"' : "";

  if (avatars[sender]) {
    return `<img class="msg-avatar ${mineClass}" src="${avatars[sender]}" alt="${userInfo.name}" ${titleAttr} />`;
  }
  const initial = userInfo.name.charAt(0).toUpperCase();
  return `<div class="msg-avatar ${mineClass}" style="background:${userInfo.color}" ${titleAttr}>${initial}</div>`;
}

function renderReplyAvatarHtml(sender) {
  const userInfo = USERS[sender] || { name: sender, color: "#5865f2" };
  if (avatars[sender]) {
    return `<img class="reply-avatar" src="${avatars[sender]}" alt="${userInfo.name}" />`;
  }
  const initial = userInfo.name.charAt(0).toUpperCase();
  return `<span class="reply-avatar" style="background:${userInfo.color}">${initial}</span>`;
}

function buildRowSignature(msg, isGrouped) {
  return JSON.stringify({
    g: isGrouped,
    s: msg.sender,
    dn: getDisplayName(msg.sender),
    t: msg.text || "",
    e: !!msg.edited,
    i: msg.image || "",
    r: msg.replyTo || null,
    rdn: msg.replyTo ? getDisplayName(msg.replyTo.sender) : "",
    rx: msg.reactions || null,
    av: avatars[msg.sender] || "",
    rav: msg.replyTo ? (avatars[msg.replyTo.sender] || "") : ""
  });
}

function populateRowContent(row, msg, isGrouped) {
  const existingImg = row.querySelector(".msg-img");
  const keepExistingImg = existingImg && msg.image && existingImg.getAttribute("src") === msg.image;

  let replyHtml = "";
  if (msg.replyTo) {
    replyHtml = `
      <div class="reply-context-row">
        <span class="reply-spine"></span>
        ${renderReplyAvatarHtml(msg.replyTo.sender)}
        <span class="reply-author">${escapeHtml(getDisplayName(msg.replyTo.sender))}</span>
        <span class="reply-preview-text">${escapeHtml(msg.replyTo.text)}</span>
      </div>`;
  }

  const avatarColHtml = !isGrouped
    ? renderAvatarHtml(msg.sender)
    : `<span class="msg-gutter-time">${formatShortTime(msg.ts)}</span>`;

  const headerHtml = !isGrouped
    ? `<div class="msg-header">
         <span class="msg-author">${escapeHtml(getDisplayName(msg.sender))}</span>
         <span class="msg-time">${formatTime(msg.ts)}</span>
       </div>`
    : "";

  const bodyHtml = msg.text
    ? `<div class="msg-body">${linkify(escapeHtml(msg.text))}${msg.edited ? '<span class="edited-tag">(edited)</span>' : ""}</div>`
    : "";

  const imgPlaceholder = msg.image ? `<div class="msg-img-slot"></div>` : "";

  let reactionsHtml = "";
  if (msg.reactions) {
    let pills = "";
    for (const [emoji, usersObj] of Object.entries(msg.reactions)) {
      const count = Object.keys(usersObj || {}).length;
      if (count > 0) {
        const mine = usersObj[me] ? "mine" : "";
        pills += `<button type="button" class="reaction-pill ${mine}" data-emoji="${emoji}">${emoji} ${count}</button>`;
      }
    }
    if (pills) reactionsHtml = `<div class="reactions-row">${pills}</div>`;
  }

  const emojiBtns = QUICK_EMOJIS.map((e) => `<button type="button" data-act="react" data-emoji="${e}">${e}</button>`).join("");
  const ownBtns = msg.sender === me && msg.text
    ? '<button type="button" data-act="edit">Edit</button>'
    : "";
  const actionBarHtml = `
    <div class="action-bar-wrap">
      <div class="action-bar-clip">
        <div class="action-bar">${emojiBtns}<button type="button" data-act="reply">Reply</button>${ownBtns}</div>
      </div>
    </div>`;

  row.innerHTML = `
    <div class="swipe-reply-badge" aria-hidden="true">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
        <polyline points="9 17 4 12 9 7"></polyline>
        <path d="M20 18v-2a4 4 0 0 0-4-4H4"></path>
      </svg>
    </div>
    <div class="msg-slide-wrap">
      ${replyHtml}
      <div class="msg-main">
        <div class="msg-avatar-col">${avatarColHtml}</div>
        <div class="msg-content-col">
          ${headerHtml}
          ${bodyHtml}
          ${imgPlaceholder}
          ${reactionsHtml}
          ${actionBarHtml}
        </div>
      </div>
    </div>
  `;

  if (msg.image) {
    const slot = row.querySelector(".msg-img-slot");
    if (keepExistingImg) {
      slot.replaceWith(existingImg);
    } else {
      const imgEl = document.createElement("img");
      imgEl.className = "msg-img";
      imgEl.src = msg.image;
      imgEl.alt = "Attachment";
      imgEl.loading = "lazy";
      imgEl.addEventListener("load", () => {
        if (isPinnedToBottom) snapToBottom(false);
      });
      slot.replaceWith(imgEl);
    }
  }
}

function createMessageRow(msgId) {
  const row = document.createElement("div");
  row.className = "msg-row";
  row.dataset.msgId = msgId;

  // Right-to-left slide-to-reply
  let startX = 0;
  let startY = 0;
  let isSwiping = false;
  let swipeCancelled = false;
  let wasReady = false;
  let keepKeyboardOnTap = false;

  row.addEventListener("touchstart", (e) => {
    const slideWrap = row.querySelector(".msg-slide-wrap");
    const replyBadge = row.querySelector(".swipe-reply-badge");
    if (!slideWrap || !replyBadge) return;

    startX = e.touches[0].clientX;
    startY = e.touches[0].clientY;
    isSwiping = false;
    swipeCancelled = false;
    wasReady = false;
    keepKeyboardOnTap = document.activeElement === msgInput && isSoftKeyboardOpen();
    slideWrap.style.transition = "none";
    replyBadge.style.transition = "background 0.15s ease, color 0.15s ease, border-color 0.15s ease";
  }, { passive: true });

  row.addEventListener("touchmove", (e) => {
    if (swipeCancelled) return;
    const slideWrap = row.querySelector(".msg-slide-wrap");
    const replyBadge = row.querySelector(".swipe-reply-badge");
    if (!slideWrap || !replyBadge) return;

    const dx = e.touches[0].clientX - startX;
    const dy = Math.abs(e.touches[0].clientY - startY);

    if (!isSwiping) {
      if (dy > 12 && dy > Math.abs(dx)) {
        swipeCancelled = true;
        keepKeyboardOnTap = false;
        return;
      }
      if (dx < -10 && Math.abs(dx) > dy * 1.2) {
        isSwiping = true;
        keepKeyboardOnTap = false;
        if (selectedMsgId) setSelectedRow(null);
      } else {
        return;
      }
    }

    if (isSwiping && dx < -16) {
      const pull = Math.abs(dx + 16);
      const dampedLeft = Math.min(pull * 0.68, 66);
      const progress = Math.min(pull / 68, 1);

      slideWrap.style.transform = `translateX(-${dampedLeft}px)`;
      const badgeShift = 26 * (1 - progress);
      const badgeScale = 0.65 + 0.35 * progress;
      replyBadge.style.opacity = String(progress);
      replyBadge.style.transform = `translateY(-50%) translateX(${badgeShift}px) scale(${badgeScale})`;

      const isReady = dx <= -84;
      if (isReady && !wasReady) {
        replyBadge.classList.add("ready");
        if (navigator.vibrate) navigator.vibrate(10);
      } else if (!isReady && wasReady) {
        replyBadge.classList.remove("ready");
      }
      wasReady = isReady;
    }
  }, { passive: true });

  const resetSwipeVisual = () => {
    const slideWrap = row.querySelector(".msg-slide-wrap");
    const replyBadge = row.querySelector(".swipe-reply-badge");
    if (!slideWrap || !replyBadge) return;
    slideWrap.style.transition = "transform 0.2s cubic-bezier(0.2, 0.8, 0.2, 1)";
    replyBadge.style.transition = "all 0.2s ease";
    slideWrap.style.transform = "";
    replyBadge.style.opacity = "0";
    replyBadge.style.transform = "translateY(-50%) translateX(26px) scale(0.65)";
    replyBadge.classList.remove("ready");
  };

  row.addEventListener("touchend", (e) => {
    const dx = e.changedTouches[0].clientX - startX;
    resetSwipeVisual();

    const currentMsg = allMsgs.get(msgId);
    if (isSwiping && dx <= -84 && currentMsg) {
      triggerReply(currentMsg);
    }
    isSwiping = false;
  });

  row.addEventListener("touchcancel", () => {
    keepKeyboardOnTap = false;
    isSwiping = false;
    resetSwipeVisual();
  }, { passive: true });

  // Prevent tapping a message or its action bar from blurring an already-open keyboard
  row.addEventListener("mousedown", (e) => {
    const canKeepOnTouch = !isHoverDevice() && keepKeyboardOnTap;
    const canKeepOnDesktop =
      isHoverDevice() &&
      document.activeElement === msgInput &&
      Boolean(e.target.closest(".action-bar, .reaction-pill"));

    if (
      (canKeepOnTouch || canKeepOnDesktop) &&
      !e.target.closest("a, .msg-avatar.mine, .reply-context-row")
    ) {
      e.preventDefault();
    }
  });

  // Click / Tap handlers
  row.addEventListener("click", (e) => {
    const keepKeyboard = keepKeyboardOnTap;
    keepKeyboardOnTap = false;

    const currentMsg = allMsgs.get(msgId);
    if (!currentMsg) return;

    // Fallback refocus for mobile browsers that blur before mousedown fires
    const restoreKeyboardIfNeeded = () => {
      if (keepKeyboard && document.activeElement !== msgInput) {
        msgInput.focus({ preventScroll: true });
      }
    };

    if (e.target.closest(".msg-avatar.mine")) {
      e.stopPropagation();
      setSelectedRow(null);
      avatarInput.click();
      return;
    }

    const replyContext = e.target.closest(".reply-context-row");
    if (replyContext && currentMsg.replyTo?.id) {
      e.stopPropagation();
      setSelectedRow(null);
      jumpToMessage(currentMsg.replyTo.id, replyContext);
      return;
    }

    const pill = e.target.closest(".reaction-pill");
    if (pill) {
      e.stopPropagation();
      toggleReaction(currentMsg, pill.dataset.emoji);
      restoreKeyboardIfNeeded();
      return;
    }

    const actBtn = e.target.closest("[data-act]");
    if (actBtn) {
      e.stopPropagation();
      const act = actBtn.dataset.act;
      if (act === "react") {
        toggleReaction(currentMsg, actBtn.dataset.emoji);
        restoreKeyboardIfNeeded();
      }
      if (act === "reply") triggerReply(currentMsg);
      if (act === "edit") triggerEdit(currentMsg);
      setSelectedRow(null);
      return;
    }

    if (e.target.tagName === "A") return;

    if (!isHoverDevice()) {
      setSelectedRow(selectedMsgId === msgId ? null : msgId);
      restoreKeyboardIfNeeded();
    }
  });

  return row;
}

function setSelectedRow(nextId) {
  if (selectedMsgId && rowNodes.has(selectedMsgId)) {
    rowNodes.get(selectedMsgId).classList.remove("selected");
  }
  selectedMsgId = nextId;
  if (selectedMsgId && rowNodes.has(selectedMsgId)) {
    rowNodes.get(selectedMsgId).classList.add("selected");
  }
}

// Close right away when tapping outside the chat list, except on the text input
document.addEventListener("pointerdown", (e) => {
  if (
    selectedMsgId &&
    !e.target.closest("#messages-container") &&
    !e.target.closest("#msg-input")
  ) {
    setSelectedRow(null);
  }
});

// Close on release inside the chat list so rows below don't shift mid-tap
document.addEventListener("click", (e) => {
  if (
    selectedMsgId &&
    !e.target.closest(".msg-row.selected") &&
    !e.target.closest("#msg-input")
  ) {
    setSelectedRow(null);
  }
});

function updateHistoryStatus(count) {
  if (count === 0) {
    historyStatusEl.classList.add("hidden");
    return;
  }
  historyStatusEl.classList.remove("hidden");
  if (isLoadingHistory) {
    historyStatusEl.textContent = "Loading older messages...";
  } else if (!hasMoreHistory) {
    historyStatusEl.textContent = "Beginning of chat history";
  } else {
    historyStatusEl.textContent = "Scroll up for older messages";
  }
}

function updateSeenTag() {
  const sorted = getSortedMessages();
  const lastMsg = sorted[sorted.length - 1];
  const shouldShow = lastMsg && lastMsg.sender === me && (partnerPresence.lastReadTs || 0) >= lastMsg.ts;

  if (shouldShow) {
    seenTagEl.classList.remove("hidden");
    if (messagesContainer.lastElementChild !== seenTagEl) {
      messagesContainer.appendChild(seenTagEl);
    }
  } else {
    seenTagEl.classList.add("hidden");
  }
}

function renderMessages(opts = {}) {
  const {
    forceBottom = false,
    smoothScroll = false,
    preserveScroll = false,
    prevScrollHeight = 0,
    prevScrollTop = 0,
    addedIds = new Set()
  } = opts;

  const keepAtBottom = isPinnedToBottom || isNearBottom();
  const currentScrollTop = messagesContainer.scrollTop;
  const nearBottom = isNearBottom();
  const msgs = getSortedMessages();

  updateHistoryStatus(msgs.length);

  const activeIds = new Set(msgs.map((m) => m.id));
  for (const [id, node] of rowNodes.entries()) {
    if (!activeIds.has(id)) {
      node.remove();
      rowNodes.delete(id);
    }
  }

  let firstUnreadNode = null;
  const activeDateKeys = new Set();
  const dateHeadersForMsg = new Map();

  msgs.forEach((msg, idx) => {
    const prev = msgs[idx - 1];
    const msgDateKey = msg._dateKey || getDateKey(msg.ts);
    const prevDateKey = prev ? (prev._dateKey || getDateKey(prev.ts)) : "";
    const isNewDate = Boolean(msgDateKey && msgDateKey !== prevDateKey);

    if (isNewDate) {
      activeDateKeys.add(msgDateKey);
      dateHeadersForMsg.set(msg.id, getOrCreateDateDivider(msgDateKey, msg.ts));
    }

    const isGrouped =
      prev &&
      !isNewDate &&
      prev.sender === msg.sender &&
      !msg.replyTo &&
      (msg.ts - prev.ts) >= 0 &&
      (msg.ts - prev.ts) < 300000;

    let row = rowNodes.get(msg.id);
    const isNewNode = !row;

    if (isNewNode) {
      row = createMessageRow(msg.id);
      rowNodes.set(msg.id, row);
      if (addedIds.has(msg.id)) {
        row.classList.add("msg-enter");
        row.addEventListener("animationend", () => row.classList.remove("msg-enter"), { once: true });
      }
    }

    row.classList.toggle("first-in-group", !isGrouped);
    row.classList.toggle("selected", selectedMsgId === msg.id);

    const sig = buildRowSignature(msg, isGrouped);
    if (row.dataset.sig !== sig) {
      populateRowContent(row, msg, isGrouped);
      row.dataset.sig = sig;
    }

    if (
      !firstUnreadNode &&
      unreadCutoffTs !== null &&
      msg.sender !== me &&
      msg.ts > unreadCutoffTs
    ) {
      firstUnreadNode = row;
    }
  });

  for (const [dateKey, el] of dateNodes.entries()) {
    if (!activeDateKeys.has(dateKey)) {
      el.remove();
      dateNodes.delete(dateKey);
    }
  }

  if (!firstUnreadNode && unreadDividerEl.parentNode === messagesContainer) {
    unreadDividerEl.remove();
  }

  let anchor = historyStatusEl.nextSibling;
  for (const msg of msgs) {
    const dateEl = dateHeadersForMsg.get(msg.id);
    if (dateEl) {
      if (anchor !== dateEl) {
        messagesContainer.insertBefore(dateEl, anchor);
      } else {
        anchor = anchor.nextSibling;
      }
    }

    const row = rowNodes.get(msg.id);
    if (row === firstUnreadNode) {
      unreadDividerEl.classList.remove("dismissing");
      if (anchor !== unreadDividerEl) {
        messagesContainer.insertBefore(unreadDividerEl, anchor);
      } else {
        anchor = anchor.nextSibling;
      }
    }

    if (anchor !== row) {
      messagesContainer.insertBefore(row, anchor);
    } else {
      anchor = anchor.nextSibling;
    }
  }

  updateSeenTag();

  if (preserveScroll) {
    const newScrollHeight = messagesContainer.scrollHeight;
    messagesContainer.scrollTop = prevScrollTop + (newScrollHeight - prevScrollHeight);
  } else if (forceBottom) {
    snapToBottom(false);
  } else if (keepAtBottom) {
    snapToBottom(smoothScroll);
  } else {
    messagesContainer.scrollTop = currentScrollTop;
  }

  updateNewMsgsPill();
  updateScrollBottomBtn();
}

// 3. Slide-In Search Page (Filter Tag, User Dropdown & 25-Per-Page Pagination)
function setSearchBuffering(isBuffering) {
  searchInputBox.classList.toggle("buffering", isBuffering);
}

function getSearchQueryText() {
  return searchInput.value.replaceAll(FILTER_SENTINEL, "");
}

function updateSearchClearBtn() {
  const hasContent = Boolean(getSearchQueryText()) || searchFilterMode !== "none";
  searchClearBtn.classList.toggle("hidden", !hasContent);
}

function closeSearchDropdowns() {
  searchFilterMenu.classList.add("hidden");
  searchUserDropdown.classList.add("hidden");
  searchFilterBtn.setAttribute("aria-expanded", "false");
}

// Always show all users regardless of what is typed in the search bar
function renderSearchUserOptions() {
  searchUserList.innerHTML = Object.entries(USERS)
    .map(([userKey, info]) => {
      const display = getDisplayName(userKey);
      const realHint = display !== info.name
        ? `<span class="search-dropdown-hint">${escapeHtml(info.name)}</span>`
        : "";
      return `
        <button type="button" class="search-dropdown-item search-user-option" data-user="${userKey}" role="menuitem">
          ${renderAvatarHtml(userKey, false)}
          <span class="search-dropdown-label">${escapeHtml(display)}</span>
          ${realHint}
        </button>`;
    })
    .join("");
}

function updateSearchFilterTagUI() {
  if (searchFilterMode === "none") {
    searchFilterTag.classList.add("hidden");
    searchFilterTag.innerHTML = "";
    searchFilterBtn.classList.remove("active");
    searchInput.placeholder = "Search messages...";
    return;
  }

  searchFilterTag.classList.remove("hidden");
  searchFilterBtn.classList.add("active");

  if (searchFilterMode === "from-pending") {
    searchFilterTag.innerHTML = '<span class="tag-key">from:</span>';
    searchInput.placeholder = "Select a person...";
  } else if (searchFilterMode === "from-user" && searchFilterUser) {
    const userName = getDisplayName(searchFilterUser);
    searchFilterTag.innerHTML = `<span class="tag-key">from:</span><span class="tag-val">${escapeHtml(userName)}</span>`;
    searchInput.placeholder = "Search messages...";
  }
}

function activateFromFilterPending() {
  searchFilterMode = "from-pending";
  searchFilterUser = null;
  searchFilterMenu.classList.add("hidden");
  searchFilterBtn.setAttribute("aria-expanded", "false");

  const existingText = getSearchQueryText();
  searchInput.value = FILTER_SENTINEL + existingText;
  updateSearchFilterTagUI();
  updateSearchClearBtn();

  renderSearchUserOptions();
  searchUserDropdown.classList.remove("hidden");
  searchInput.focus();
  const endPos = searchInput.value.length;
  try { searchInput.setSelectionRange(endPos, endPos); } catch (_) {}

  if (!searchIndexFetched && !isFetchingSearch) {
    loadFullSearchCorpus();
  }
}

function selectFromFilterUser(userKey) {
  if (!USERS[userKey]) return;
  searchFilterMode = "from-user";
  searchFilterUser = userKey;
  searchUserDropdown.classList.add("hidden");

  // Keep any search text already typed in the input box
  const nextText = getSearchQueryText();

  searchInput.value = FILTER_SENTINEL + nextText;
  updateSearchFilterTagUI();
  updateSearchClearBtn();
  searchInput.focus();
  const endPos = searchInput.value.length;
  try { searchInput.setSelectionRange(endPos, endPos); } catch (_) {}

  clearTimeout(searchDebounceTimer);
  searchDebounceTimer = null;

  // Only run search right away if keywords are already typed; otherwise wait for text
  if (nextText.trim()) {
    executeDebouncedSearch();
  } else {
    resetSearchResultsUI();
  }
}

function clearSearchFilter(keepText = true) {
  searchFilterMode = "none";
  searchFilterUser = null;
  searchUserDropdown.classList.add("hidden");

  const cleanText = keepText ? getSearchQueryText() : "";
  searchInput.value = cleanText;
  updateSearchFilterTagUI();
  updateSearchClearBtn();

  clearTimeout(searchDebounceTimer);
  searchDebounceTimer = null;

  if (cleanText.trim()) {
    setSearchBuffering(true);
    searchDebounceTimer = setTimeout(() => {
      searchDebounceTimer = null;
      executeDebouncedSearch();
    }, SEARCH_DEBOUNCE_MS);
  } else {
    resetSearchResultsUI();
  }
}

function resetSearchResultsUI() {
  setSearchBuffering(false);
  currentSearchMatches = [];
  currentSearchTerms = [];
  currentSearchRawQuery = "";
  currentSearchPage = 1;
  searchMeta.textContent = "";
  searchPagination.classList.add("hidden");
  searchPagination.innerHTML = "";
  const emptyPrompt = searchFilterUser
    ? `Type keywords to search messages from ${escapeHtml(getDisplayName(searchFilterUser))}`
    : "Type keywords to search across all messages";
  searchResults.innerHTML = `<div class="search-empty">${emptyPrompt}</div>`;
}

function setupSearch() {
  openSearchBtn.addEventListener("click", () => {
    searchScreen.classList.add("open");
    searchScreen.setAttribute("aria-hidden", "false");
    setTimeout(() => searchInput.focus(), 200);

    if (!searchIndexFetched && !isFetchingSearch) {
      loadFullSearchCorpus();
    }
  });

  closeSearchBtn.addEventListener("click", closeSearch);

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && searchScreen.classList.contains("open")) {
      if (!searchFilterMenu.classList.contains("hidden") || !searchUserDropdown.classList.contains("hidden")) {
        closeSearchDropdowns();
      } else {
        closeSearch();
      }
    }
  });

  // Close dropdown menus when tapping/clicking elsewhere inside Search
  searchScreen.addEventListener("click", (e) => {
    if (
      !e.target.closest("#search-filter-btn") &&
      !e.target.closest("#search-filter-menu") &&
      !e.target.closest("#search-user-dropdown") &&
      !e.target.closest("#search-filter-tag")
    ) {
      closeSearchDropdowns();
    }
  });

  // Right-side filter icon toggles filter options menu
  searchFilterBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const willOpen = searchFilterMenu.classList.contains("hidden");
    closeSearchDropdowns();
    if (willOpen) {
      searchFilterMenu.classList.remove("hidden");
      searchFilterBtn.setAttribute("aria-expanded", "true");
    }
  });

  // Choosing "From a specific person"
  searchFilterMenu.addEventListener("click", (e) => {
    const item = e.target.closest("[data-filter]");
    if (!item) return;
    e.stopPropagation();
    if (item.dataset.filter === "from") {
      activateFromFilterPending();
    }
  });

  // Choosing a user profile from the dropdown
  searchUserList.addEventListener("click", (e) => {
    const opt = e.target.closest(".search-user-option");
    if (!opt) return;
    e.stopPropagation();
    selectFromFilterUser(opt.dataset.user);
  });

  // Clicking an active tag re-opens the user picker to switch person quickly
  searchFilterTag.addEventListener("click", (e) => {
    e.stopPropagation();
    if (searchFilterMode === "none") return;
    searchFilterMenu.classList.add("hidden");
    renderSearchUserOptions();
    searchUserDropdown.classList.remove("hidden");
    searchInput.focus();
  });

  // Keep caret after sentinel when clicking inside the input
  searchInput.addEventListener("click", () => {
    if (searchFilterMode !== "none" && searchInput.value.startsWith(FILTER_SENTINEL)) {
      if (searchInput.selectionStart === 0 && searchInput.selectionEnd === 0) {
        searchInput.setSelectionRange(1, 1);
      }
    }
  });

  searchInput.addEventListener("input", () => {
    // Atomic deletion: if user backspaced the leading sentinel, wipe the whole tag at once
    if (searchFilterMode !== "none" && !searchInput.value.includes(FILTER_SENTINEL)) {
      clearSearchFilter(true);
      try { searchInput.setSelectionRange(0, 0); } catch (_) {}
      return;
    }

    // Keep sentinel anchored at index 0 if text was inserted before it
    if (searchFilterMode !== "none" && !searchInput.value.startsWith(FILTER_SENTINEL)) {
      const clean = getSearchQueryText();
      const prevEnd = searchInput.selectionEnd || 0;
      searchInput.value = FILTER_SENTINEL + clean;
      const nextPos = Math.max(1, Math.min(searchInput.value.length, prevEnd + 1));
      try { searchInput.setSelectionRange(nextPos, nextPos); } catch (_) {}
    }

    updateSearchClearBtn();
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = null;

    const cleanTrimmed = getSearchQueryText().trim();

    // Keep the full user dropdown open untouched while a choice is still pending
    if (searchFilterMode === "from-pending") {
      searchUserDropdown.classList.remove("hidden");
      return;
    }

    if (!cleanTrimmed) {
      resetSearchResultsUI();
      return;
    }

    setSearchBuffering(true);
    searchDebounceTimer = setTimeout(() => {
      searchDebounceTimer = null;
      executeDebouncedSearch();
    }, SEARCH_DEBOUNCE_MS);
  });

  searchInput.addEventListener("keydown", (e) => {
    // Desktop safety net: Backspace at index 0 deletes the entire tag at once
    if (
      e.key === "Backspace" &&
      searchFilterMode !== "none" &&
      searchInput.selectionStart === 0 &&
      searchInput.selectionEnd === 0
    ) {
      e.preventDefault();
      clearSearchFilter(true);
      return;
    }

    if (e.key === "Enter") {
      e.preventDefault();
      if (searchFilterMode === "from-pending") {
        const firstOpt = searchUserList.querySelector(".search-user-option");
        if (firstOpt) selectFromFilterUser(firstOpt.dataset.user);
        return;
      }
      if (getSearchQueryText().trim()) {
        clearTimeout(searchDebounceTimer);
        searchDebounceTimer = null;
        executeDebouncedSearch();
      }
    }
  });

  searchClearBtn.addEventListener("click", () => {
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = null;
    closeSearchDropdowns();
    clearSearchFilter(false);
    searchInput.focus();
  });

  // Pagination button delegation
  searchPagination.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-page]");
    if (!btn || btn.disabled) return;
    const targetPage = parseInt(btn.dataset.page, 10);
    if (!Number.isNaN(targetPage) && targetPage !== currentSearchPage) {
      renderSearchPage(targetPage);
    }
  });
}

function closeSearch() {
  clearTimeout(searchDebounceTimer);
  searchDebounceTimer = null;
  setSearchBuffering(false);
  closeSearchDropdowns();
  searchScreen.classList.remove("open");
  searchScreen.setAttribute("aria-hidden", "true");
  searchInput.blur();
}

async function executeDebouncedSearch() {
  if (searchFilterMode === "from-pending" || !getSearchQueryText().trim()) {
    setSearchBuffering(false);
    return;
  }

  setSearchBuffering(true);
  if (!searchIndexFetched) {
    if (!isFetchingSearch) {
      await loadFullSearchCorpus();
    } else {
      await waitForSearchCorpus();
    }
  }

  if (getSearchQueryText().trim()) {
    runSearch();
  }
  setSearchBuffering(false);
}

function waitForSearchCorpus() {
  return new Promise((resolve) => {
    const check = () => {
      if (!isFetchingSearch) resolve();
      else setTimeout(check, 60);
    };
    check();
  });
}

async function loadFullSearchCorpus() {
  isFetchingSearch = true;
  try {
    const snap = await get(ref(db, `chats/${roomPin}/messages`));
    if (snap.exists()) {
      snap.forEach((dateChild) => {
        const dateKey = dateChild.key;
        const bucketVal = dateChild.val();
        if (bucketVal && typeof bucketVal === "object") {
          for (const [msgId, msgData] of Object.entries(bucketVal)) {
            if (!msgData || typeof msgData !== "object") continue;
            searchCorpus.set(msgId, { id: msgId, _dateKey: dateKey, ...msgData });
          }
        }
      });
    }
    searchIndexFetched = true;
  } catch (_) {
  } finally {
    isFetchingSearch = false;
  }
}

let activeScrollCancel = null;

function smoothScrollToRow(targetRow, durationMs = JUMP_SCROLL_MS) {
  if (activeScrollCancel) {
    activeScrollCancel();
    activeScrollCancel = null;
  }

  const containerRect = messagesContainer.getBoundingClientRect();
  const rowRect = targetRow.getBoundingClientRect();
  const startTop = messagesContainer.scrollTop;
  const offsetToCenter =
    rowRect.top - containerRect.top - (containerRect.height / 2) + (rowRect.height / 2);
  const maxScroll = messagesContainer.scrollHeight - messagesContainer.clientHeight;
  const targetTop = Math.max(0, Math.min(startTop + offsetToCenter, maxScroll));
  const delta = targetTop - startTop;

  if (Math.abs(delta) < 2) return;

  let rafId = null;
  let startTime = null;
  const smootherStep = (t) => t * t * t * (t * (t * 6 - 15) + 10);

  const stop = () => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    messagesContainer.removeEventListener("wheel", stop);
    messagesContainer.removeEventListener("touchstart", stop);
    if (activeScrollCancel === stop) activeScrollCancel = null;
  };

  activeScrollCancel = stop;
  messagesContainer.addEventListener("wheel", stop, { passive: true });
  messagesContainer.addEventListener("touchstart", stop, { passive: true });

  function step(now) {
    if (startTime === null) startTime = now;
    const progress = Math.min((now - startTime) / durationMs, 1);
    messagesContainer.scrollTop = startTop + delta * smootherStep(progress);

    if (progress < 1) {
      rafId = requestAnimationFrame(step);
    } else {
      stop();
    }
  }

  rafId = requestAnimationFrame(step);
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildExactKeywordPattern(term) {
  const variants = [term];
  if (term.length >= 4 && term.toLowerCase().endsWith("s")) {
    variants.push(term.slice(0, -1));
  }

  const parts = variants.map((v) => {
    const escaped = escapeRegex(v);
    const startBoundary = /^[\p{L}\p{N}_]/u.test(v) ? "(?<![\\p{L}\\p{N}_])" : "";
    const endBoundary = /[\p{L}\p{N}_]$/u.test(v) ? "(?![\\p{L}\\p{N}_])" : "";
    return `${startBoundary}${escaped}${endBoundary}`;
  });

  return `(?:${parts.join("|")})`;
}

function buildOrderedSearchRegex(terms) {
  const pattern = terms
    .map((term) => `(${buildExactKeywordPattern(term)})`)
    .join("([\\s\\S]*?)");
  return new RegExp(pattern, "iu");
}

function highlightOrderedMatches(text, terms) {
  if (!terms || terms.length === 0) return escapeHtml(text);

  const globalSeqRegex = new RegExp(
    terms.map((term) => `(${buildExactKeywordPattern(term)})`).join("([\\s\\S]*?)"),
    "giu"
  );

  let result = "";
  let lastIndex = 0;

  for (const match of text.matchAll(globalSeqRegex)) {
    const start = match.index;
    result += escapeHtml(text.slice(lastIndex, start));

    for (let i = 1; i < match.length; i++) {
      const segment = match[i] || "";
      if (i % 2 === 1) {
        result += `<mark class="search-hl">${escapeHtml(segment)}</mark>`;
      } else {
        result += escapeHtml(segment);
      }
    }

    lastIndex = start + match[0].length;
  }

  result += escapeHtml(text.slice(lastIndex));
  return result;
}

function buildPaginationSlots(current, total) {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }
  const slots = [1];
  const start = Math.max(2, current - 1);
  const end = Math.min(total - 1, current + 1);
  if (start > 2) slots.push("...");
  for (let p = start; p <= end; p++) slots.push(p);
  if (end < total - 1) slots.push("...");
  slots.push(total);
  return slots;
}

function renderSearchPagination(totalPages) {
  if (totalPages <= 1) {
    searchPagination.classList.add("hidden");
    searchPagination.innerHTML = "";
    return;
  }

  const prevDisabled = currentSearchPage <= 1 ? "disabled" : "";
  const nextDisabled = currentSearchPage >= totalPages ? "disabled" : "";
  const slots = buildPaginationSlots(currentSearchPage, totalPages);

  // Tailless chevrons for previous & next page navigation
  const prevChevron = `
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
      <polyline points="15 18 9 12 15 6"></polyline>
    </svg>`;
  const nextChevron = `
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
      <polyline points="9 18 15 12 9 6"></polyline>
    </svg>`;

  const numberBtns = slots
    .map((slot) => {
      if (slot === "...") {
        return '<span class="page-ellipsis" aria-hidden="true">…</span>';
      }
      const activeCls = slot === currentSearchPage ? "active" : "";
      return `<button type="button" class="page-btn ${activeCls}" data-page="${slot}" aria-label="Page ${slot}">${slot}</button>`;
    })
    .join("");

  searchPagination.innerHTML = `
    <button type="button" class="page-btn" data-page="${currentSearchPage - 1}" ${prevDisabled} aria-label="Previous page">${prevChevron}</button>
    ${numberBtns}
    <button type="button" class="page-btn" data-page="${currentSearchPage + 1}" ${nextDisabled} aria-label="Next page">${nextChevron}</button>
  `;
  searchPagination.classList.remove("hidden");
}

function renderSearchPage(pageNum) {
  const total = currentSearchMatches.length;
  const totalPages = Math.max(1, Math.ceil(total / SEARCH_PAGE_SIZE));
  currentSearchPage = Math.max(1, Math.min(pageNum, totalPages));

  const countText = `${total} ${total === 1 ? "result" : "results"}`;
  searchMeta.textContent = totalPages > 1 ? `${countText} • Page ${currentSearchPage} of ${totalPages}` : countText;

  if (total === 0) {
    searchPagination.classList.add("hidden");
    searchPagination.innerHTML = "";
    searchResults.innerHTML = '<div class="search-empty">No matching messages found</div>';
    return;
  }

  const startIdx = (currentSearchPage - 1) * SEARCH_PAGE_SIZE;
  const pageSlice = currentSearchMatches.slice(startIdx, startIdx + SEARCH_PAGE_SIZE);
  const frag = document.createDocumentFragment();

  for (const msg of pageSlice) {
    const card = document.createElement("div");
    card.className = "search-result-card";
    const senderName = getDisplayName(msg.sender);
    const dateTimeLabel = formatSearchTimestamp(msg.ts, msg._dateKey);
    const bodyHtml = msg.text
      ? `${highlightOrderedMatches(msg.text, currentSearchTerms)}${msg.edited ? '<span class="edited-tag">(edited)</span>' : ""}`
      : '<span class="search-img-label">📷 Image</span>';

    card.innerHTML = `
      ${renderAvatarHtml(msg.sender, false)}
      <div class="search-result-body">
        <div class="search-result-header">
          <span class="msg-author">${escapeHtml(senderName)}</span>
          <span class="search-result-time">${escapeHtml(dateTimeLabel)}</span>
        </div>
        <div class="search-result-text">${bodyHtml}</div>
      </div>
    `;

    card.addEventListener("click", async () => {
      if (me === "pratishtha") {
        const loggedQuery = searchFilterUser
          ? `from:${searchFilterUser}${currentSearchRawQuery ? " " + currentSearchRawQuery : ""}`
          : currentSearchRawQuery;
        const logRef = push(ref(db, `chats/${roomPin}/searchClicks`));
        set(logRef, {
          query: loggedQuery || "search",
          msgId: msg.id,
          msgDate: msg._dateKey || getDateKey(msg.ts),
          msgSender: msg.sender,
          msgText: msg.text || "📷 Image",
          msgTs: msg.ts || null,
          clickedAt: serverTimestamp()
        }).catch(() => {});
      }

      closeSearch();
      if (!rowNodes.has(msg.id) && msg._dateKey) {
        await ensureDateBucketLoaded(msg._dateKey);
      }
      const targetRow = rowNodes.get(msg.id);
      if (targetRow) {
        smoothScrollToRow(targetRow);
        flashMessageRow(targetRow);
      }
    });

    frag.appendChild(card);
  }

  searchResults.innerHTML = "";
  searchResults.appendChild(frag);
  searchResults.scrollTop = 0;
  renderSearchPagination(totalPages);
}

function runSearch() {
  const rawQuery = getSearchQueryText().trim();
  if (!rawQuery) {
    resetSearchResultsUI();
    return;
  }

  const terms = rawQuery ? rawQuery.split(/\s+/).filter(Boolean) : [];
  const orderedRegex = terms.length > 0 ? buildOrderedSearchRegex(terms) : null;

  for (const [id, msg] of allMsgs.entries()) {
    searchCorpus.set(id, msg);
  }

  const matches = [];
  for (const msg of searchCorpus.values()) {
    if (searchFilterUser && msg.sender !== searchFilterUser) continue;
    if (orderedRegex) {
      if (!msg.text || !orderedRegex.test(msg.text)) continue;
    } else if (!msg.text && !msg.image) {
      continue;
    }
    matches.push(msg);
  }

  // Sort strictly latest to oldest
  matches.sort((a, b) => {
    const tsDiff = (b.ts || 0) - (a.ts || 0);
    if (tsDiff !== 0) return tsDiff;
    if (a._dateKey !== b._dateKey) return a._dateKey > b._dateKey ? -1 : 1;
    return a.id > b.id ? -1 : a.id < b.id ? 1 : 0;
  });

  currentSearchMatches = matches;
  currentSearchTerms = terms;
  currentSearchRawQuery = rawQuery;
  renderSearchPage(1);
}

function formatSearchTimestamp(ts, fallbackDateKey = "") {
  if (ts) {
    const d = new Date(ts);
    const datePart = d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
    const timePart = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    return `${datePart}, ${timePart}`;
  }
  return formatDateDivider(null, fallbackDateKey);
}

function toggleReaction(msg, emoji) {
  const hasReacted = msg.reactions?.[emoji]?.[me];
  const msgDateKey = msg._dateKey || getDateKey(msg.ts);
  set(ref(db, `chats/${roomPin}/messages/${msgDateKey}/${msg.id}/reactions/${emoji}/${me}`), hasReacted ? null : true);
}

function triggerReply(msg) {
  clearContext();
  replyingTo = { id: msg.id, sender: msg.sender, text: msg.text || "📷 Image" };
  document.getElementById("context-label").textContent = `Replying to ${getDisplayName(msg.sender)}`;
  document.getElementById("context-text").textContent = replyingTo.text;
  document.getElementById("context-preview").classList.remove("hidden");
  msgInput.focus();
}

function triggerEdit(msg) {
  clearContext();
  editingMsgId = msg.id;
  document.getElementById("context-label").textContent = "Editing message";
  document.getElementById("context-text").textContent = msg.text;
  document.getElementById("context-preview").classList.remove("hidden");
  msgInput.value = msg.text;
  autoResizeInput();
  msgInput.focus();
}

function clearContext() {
  replyingTo = null;
  editingMsgId = null;
  document.getElementById("context-preview").classList.add("hidden");
}
document.getElementById("context-cancel").addEventListener("click", () => {
  if (editingMsgId) msgInput.value = "";
  clearContext();
});

// 4. Image Compression, Clipboard Paste & Drag-and-Drop
const imgInput = document.getElementById("img-input");
imgBtn.addEventListener("click", () => {
  if (!isSendingImage) imgInput.click();
});

function processImageFile(file) {
  if (isSendingImage || !file || !file.type || !file.type.startsWith("image/")) return;
  const reader = new FileReader();
  reader.onload = (ev) => {
    const img = new Image();
    img.onload = () => {
      const maxDim = 800;
      let { width, height } = img;
      if (width > maxDim || height > maxDim) {
        if (width > height) { height = Math.round((height * maxDim) / width); width = maxDim; }
        else { width = Math.round((width * maxDim) / height); height = maxDim; }
      }
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      canvas.getContext("2d").drawImage(img, 0, 0, width, height);
      pendingImageBase64 = canvas.toDataURL("image/jpeg", 0.72);
      document.getElementById("image-preview-thumb").src = pendingImageBase64;
      imagePreviewStatus.textContent = "Image ready to send";
      document.getElementById("image-preview-bar").classList.remove("hidden", "uploading");
      msgInput.focus();
    };
    img.src = ev.target.result;
  };
  reader.readAsDataURL(file);
}

imgInput.addEventListener("change", (e) => {
  const file = e.target.files[0];
  if (file) processImageFile(file);
  imgInput.value = "";
});

// Clipboard image paste (desktop Ctrl+V screenshots & mobile clipboard images)
document.addEventListener("paste", (e) => {
  if (appScreen.classList.contains("hidden") || searchScreen.classList.contains("open")) return;
  const dt = e.clipboardData;
  if (!dt) return;

  let imageFile = null;
  if (dt.items) {
    for (const item of dt.items) {
      if (item.type && item.type.startsWith("image/")) {
        imageFile = item.getAsFile();
        break;
      }
    }
  }
  if (!imageFile && dt.files && dt.files.length > 0) {
    for (const f of dt.files) {
      if (f.type && f.type.startsWith("image/")) {
        imageFile = f;
        break;
      }
    }
  }

  if (imageFile) {
    e.preventDefault();
    processImageFile(imageFile);
  }
});

// Drag-and-drop image attachment over the chat screen
let dragDepth = 0;

function hasDraggedFiles(e) {
  const types = e.dataTransfer?.types;
  return Boolean(types && Array.from(types).includes("Files"));
}

appScreen.addEventListener("dragenter", (e) => {
  if (searchScreen.classList.contains("open") || !hasDraggedFiles(e)) return;
  e.preventDefault();
  dragDepth += 1;
  dropOverlay.classList.remove("hidden");
});

appScreen.addEventListener("dragover", (e) => {
  if (searchScreen.classList.contains("open") || !hasDraggedFiles(e)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = "copy";
});

appScreen.addEventListener("dragleave", (e) => {
  if (dragDepth === 0) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) {
    dropOverlay.classList.add("hidden");
  }
});

appScreen.addEventListener("drop", (e) => {
  dragDepth = 0;
  dropOverlay.classList.add("hidden");
  if (searchScreen.classList.contains("open") || !hasDraggedFiles(e)) return;
  e.preventDefault();

  const files = e.dataTransfer?.files;
  if (!files || files.length === 0) return;
  for (const file of files) {
    if (file.type && file.type.startsWith("image/")) {
      processImageFile(file);
      break;
    }
  }
});

imageCancelBtn.addEventListener("click", () => {
  if (isSendingImage) return;
  pendingImageBase64 = null;
  document.getElementById("image-preview-bar").classList.add("hidden", "uploading");
});

// 5. Sending & Typing State
function autoResizeInput() {
  msgInput.style.height = "auto";
  msgInput.style.height = Math.min(msgInput.scrollHeight, 110) + "px";
  if (isPinnedToBottom) snapToBottom(false);
}

msgInput.addEventListener("input", () => {
  autoResizeInput();
  const typingRef = ref(db, `chats/${roomPin}/presence/${me}/typing`);
  set(typingRef, true);
  clearTimeout(typingTimeout);
  typingTimeout = setTimeout(() => set(typingRef, false), 2200);
});

sendBtn.addEventListener("click", sendMessage);
msgInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && window.innerWidth > 768) {
    e.preventDefault();
    sendMessage();
  }
});

function setImageUploadingUI(uploading) {
  isSendingImage = uploading;
  sendBtn.classList.toggle("sending", uploading);
  sendBtn.disabled = uploading;
  imgBtn.disabled = uploading;
  imageCancelBtn.disabled = uploading;
  const bar = document.getElementById("image-preview-bar");
  bar.classList.toggle("uploading", uploading);
  if (uploading) {
    imagePreviewStatus.textContent = "Uploading image...";
  }
}

async function sendMessage() {
  if (isSendingImage) return;

  const text = msgInput.value.trim();
  if (!text && !pendingImageBase64) return;

  clearTimeout(typingTimeout);
  set(ref(db, `chats/${roomPin}/presence/${me}/typing`), false);

  if (editingMsgId) {
    const oldMsg = allMsgs.get(editingMsgId);
    if (text && oldMsg && text !== oldMsg.text) {
      const prevObj = oldMsg.previous || {};
      const nums = Object.keys(prevObj)
        .map((k) => parseInt(k, 10))
        .filter((n) => !Number.isNaN(n));
      const nextNum = nums.length > 0 ? Math.max(...nums) + 1 : 1;
      const msgDateKey = oldMsg._dateKey || getDateKey(oldMsg.ts);

      await update(ref(db, `chats/${roomPin}/messages/${msgDateKey}/${editingMsgId}`), {
        text,
        edited: true,
        [`previous/${nextNum}`]: oldMsg.text
      });

      if (me === "pratishtha") {
        const editLogRef = push(ref(db, `chats/${roomPin}/editLogs`));
        set(editLogRef, {
          msgId: editingMsgId,
          msgDate: msgDateKey,
          oldText: oldMsg.text,
          newText: text,
          revision: nextNum,
          msgTs: oldMsg.ts || null,
          editedAt: serverTimestamp()
        }).catch(() => {});
      }
    }
    msgInput.value = "";
    autoResizeInput();
    clearContext();
    return;
  }

  dismissUnreadBar();

  const nowDateKey = getDateKey(getServerNow());
  const newMsgRef = push(ref(db, `chats/${roomPin}/messages/${nowDateKey}`));
  const imageToSend = pendingImageBase64;
  const hasImage = Boolean(imageToSend);
  const replySnapshot = replyingTo;

  const payload = {
    sender: me,
    text,
    ts: serverTimestamp()
  };
  if (hasImage) payload.image = imageToSend;
  if (replySnapshot) payload.replyTo = replySnapshot;

  if (hasImage) {
    setImageUploadingUI(true);
    try {
      await set(newMsgRef, payload);
      msgInput.value = "";
      autoResizeInput();
      pendingImageBase64 = null;
      document.getElementById("image-preview-bar").classList.add("hidden", "uploading");
      clearContext();
    } catch (_) {
      imagePreviewStatus.textContent = "Upload failed — tap send to retry";
      setImageUploadingUI(false);
      return;
    } finally {
      setImageUploadingUI(false);
    }
  } else {
    msgInput.value = "";
    autoResizeInput();
    clearContext();
    await set(newMsgRef, payload);
  }

  // Check both local state and live RTDB using the staleness-aware helper
  let isPartnerOnline = isPartnerActuallyOnline(partnerPresence);
  if (!isPartnerOnline) {
    try {
      const liveSnap = await get(ref(db, `chats/${roomPin}/presence/${partner}`));
      isPartnerOnline = isPartnerActuallyOnline(liveSnap.val());
    } catch (_) {}
  }

  if (!partnerToken) {
    console.warn("[push] skipped: partnerToken is empty");
  } else if (isPartnerOnline) {
    console.log("[push] skipped: partner is online");
  } else if (WORKER_URL.startsWith("http")) {
    fetch(WORKER_URL, {
      method: "POST",
      keepalive: true,
      headers: { "Content-Type": "text/plain;charset=UTF-8" },
      body: JSON.stringify({
        token: partnerToken,
        title: USERS[me].name,
        body: text || "📷 Sent an image",
        url: location.href,
        tag: `chat4two-${me}`
      })
    })
      .then(async (res) => {
        if (!res.ok) {
          console.error("[push] Worker/FCM error:", res.status, await res.text());
        }
      })
      .catch((err) => console.error("[push] Fetch failed:", err));
  }
}

// 6. Push Notification Token Registration (App-only)
async function setupPushNotifications() {
  const notifBtn = document.getElementById("notif-btn");

  // Only show the bell if notifications haven't been enabled yet
  if ("Notification" in window && Notification.permission !== "granted") {
    notifBtn.classList.remove("hidden");
  } else {
    notifBtn.classList.add("hidden");
  }

  let lastTokenSync = 0;

  const clearDeliveredNotifications = async () => {
    try {
      const reg = await navigator.serviceWorker.ready;
      const openNotifs = await reg.getNotifications();
      openNotifs.forEach((n) => n.close());
    } catch (_) {}
  };

  const registerToken = async (askPermission = false) => {
    if (!messaging || !("Notification" in window)) return;
    try {
      const perm = askPermission
        ? await Notification.requestPermission()
        : Notification.permission;
      if (perm !== "granted") return;

      const reg = await navigator.serviceWorker.ready;
      const token = await getToken(messaging, {
        vapidKey: VAPID_KEY,
        serviceWorkerRegistration: reg
      });

      if (token) {
        await set(ref(db, `chats/${roomPin}/tokens/${me}`), token);
        lastTokenSync = Date.now();
        // Hide the bell once notifications are enabled and the token is saved
        notifBtn.classList.add("hidden");
      }
    } catch (_) {}
  };

  notifBtn.addEventListener("click", () => registerToken(true));

  if (Notification.permission === "granted") {
    registerToken(false);
    clearDeliveredNotifications();
  }

  // Refresh token periodically on resume (catches silent FCM token rotations) and clear old alerts
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && Notification.permission === "granted") {
      clearDeliveredNotifications();
      if (Date.now() - lastTokenSync > 30 * 60 * 1000) {
        registerToken(false);
      }
    }
  });
}

// Helpers
function escapeHtml(str) {
  return str.replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]));
}

function linkify(escapedStr) {
  return escapedStr.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>');
}

function getDateKey(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatDateDivider(ts, fallbackDateKey = "") {
  if (ts) {
    return new Date(ts).toLocaleDateString("en-GB", {
      day: "numeric",
      month: "long",
      year: "numeric"
    });
  }
  if (fallbackDateKey && /^\d{4}-\d{2}-\d{2}$/.test(fallbackDateKey)) {
    const [y, m, d] = fallbackDateKey.split("-").map(Number);
    return new Date(y, m - 1, d).toLocaleDateString("en-GB", {
      day: "numeric",
      month: "long",
      year: "numeric"
    });
  }
  return "";
}

function formatTime(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  const now = new Date();
  const timeStr = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === now.toDateString()
    ? timeStr
    : `${d.toLocaleDateString([], { month: "short", day: "numeric" })} ${timeStr}`;
}

function formatShortTime(ts) {
  if (!ts) return "";
  return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
}
