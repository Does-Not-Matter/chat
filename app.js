import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getDatabase, ref, push, set, update, get,
  onValue, serverTimestamp, query, orderByKey, limitToLast, endBefore, startAt, endAt
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { getMessaging, getToken } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging.js";
import { firebaseConfig, VAPID_KEY, WORKER_URL } from "./config.js";
import { createLoginFx } from "./login-fx.js?v=2";
import { createPresenceManager } from "./presence.js?v=2";
import { initLogoutIce } from "./logout-ice.js?v=2";

const USERS = {
  abhi: { name: "Abhi", color: "#5865f2" },
  pratishtha: { name: "Pratishtha", color: "#0d9488" }
};

function getDisplayName(userKey) {
  const custom = typeof nicknames[userKey] === "string" ? nicknames[userKey].trim() : "";
  return custom || USERS[userKey]?.name || userKey;
}

const QUICK_EMOJIS = ["👍", "❤️", "😂", "😮", "😢"];
const LIVE_DATE_BUCKETS = 2;
const OLDER_DATE_BUCKETS = 2;
const SEARCH_DEBOUNCE_MS = 1000;
const SEARCH_PAGE_SIZE = 25;
const FILTER_SENTINEL = "\u200B"; // Enables single-backspace atomic tag deletion on desktop & mobile keyboards
const JUMP_SCROLL_MS = 813;       // 7% slower than 760ms
const JUMP_FLASH_MS = 1748;       // 7.5% shorter than 1890ms

const app = initializeApp(firebaseConfig);
const db = getDatabase(app);
let messaging = null;
try { messaging = getMessaging(app); } catch (_) {}

const isStandaloneApp = () =>
  window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
const isHoverDevice = () =>
  window.matchMedia("(hover: hover) and (pointer: fine)").matches;
const isGifUrl = (val) => typeof val === "string" && /^https?:\/\//i.test(val);

const presence = createPresenceManager({ db, isHoverDevice });

// State
let me = localStorage.getItem("c4t_user") || "";
let roomPin = localStorage.getItem("c4t_pin") || "";
let partner = me === "abhi" ? "pratishtha" : "abhi";
let avatars = {};
let nicknames = {};
let unreadCutoffTs = null;
let unreadBarDismissed = false;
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
let isJumpingToReply = false;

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
const appLoader = document.getElementById("app-loader");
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

// GIF Picker DOM Elements
const gifBtn = document.getElementById("gif-btn");
const gifPicker = document.getElementById("gif-picker");
const gifTabTrending = document.getElementById("gif-tab-trending");
const gifTabFavorites = document.getElementById("gif-tab-favorites");
const gifFavCount = document.getElementById("gif-fav-count");
const gifSearchInput = document.getElementById("gif-search-input");
const gifSearchClear = document.getElementById("gif-search-clear");
const gifCloseBtn = document.getElementById("gif-close-btn");
const gifGridWrap = document.getElementById("gif-grid-wrap");
const gifSectionLabel = document.getElementById("gif-section-label");
const gifMasonry = document.getElementById("gif-masonry");
const gifStatus = document.getElementById("gif-status");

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

// Snowflake Loading Overlay Gate (batches initial render once so the spin never stutters)
const bootReady = { presence: false, avatars: false, nicknames: false, messages: false };
const MIN_LOADER_MS = 340;
let initialRenderComplete = false;
let loaderDismissed = false;
let loaderShownAt = performance.now();
let loaderFallbackTimer = null;
let loaderSpinStopTimer = null;

function showAppLoader() {
  if (!appLoader) return;
  loaderDismissed = false;
  loaderShownAt = performance.now();
  clearTimeout(loaderSpinStopTimer);
  appLoader.classList.remove("instant-hide");
  appLoader.classList.add("active", "spinning");
  clearTimeout(loaderFallbackTimer);
  // Safety valve if network is offline or slow
  loaderFallbackTimer = setTimeout(() => finishInitialBoot(), 4500);
}

function hideAppLoader(immediate = false) {
  if (!appLoader || loaderDismissed) return;
  loaderDismissed = true;
  clearTimeout(loaderFallbackTimer);
  clearTimeout(loaderSpinStopTimer);

  if (immediate) {
    appLoader.classList.add("instant-hide");
    document.documentElement.classList.remove("has-session");
    appLoader.classList.remove("active", "spinning");
    requestAnimationFrame(() => appLoader.classList.remove("instant-hide"));
    return;
  }

  const startFadeOut = () => {
    appLoader.classList.add("active", "spinning");
    document.documentElement.classList.remove("has-session");

    // Let layout, scroll snap, and async image decodes settle before fading opacity
    requestAnimationFrame(() => {
      snapToBottom(false);
      setTimeout(() => {
        requestAnimationFrame(() => {
          appLoader.classList.remove("active");
          // Pause rotation only after the fade-out finishes
          loaderSpinStopTimer = setTimeout(() => {
            appLoader.classList.remove("spinning");
          }, 560);
        });
      }, 90);
    });
  };

  const remainingMs = Math.max(0, MIN_LOADER_MS - (performance.now() - loaderShownAt));
  if (remainingMs > 0) {
    setTimeout(startFadeOut, remainingMs);
  } else {
    startFadeOut();
  }
}

function finishInitialBoot() {
  if (!initialRenderComplete) {
    initialRenderComplete = true;
    renderMessages({ forceBottom: true });
  }
  hideAppLoader();
}

function markBootPartReady(part) {
  if (bootReady[part]) return;
  bootReady[part] = true;
  if (bootReady.presence && bootReady.avatars && bootReady.nicknames && bootReady.messages) {
    finishInitialBoot();
  }
}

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

// Login Gate Physics & UI Handlers
const loginFx = createLoginFx({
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
});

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

  loginBtn.disabled = true;
  loginBtn.textContent = "Checking...";
  loginError.textContent = "";

  try {
    await get(ref(db, `chats/${pin}/pinned`));
    showAppLoader();
    me = user;
    roomPin = pin;
    localStorage.setItem("c4t_user", me);
    localStorage.setItem("c4t_pin", roomPin);
    await startChat();
  } catch (_) {
    localStorage.removeItem("c4t_pin");
    hideAppLoader(true);
    loginFx.ensureChainRunning();
    loginError.textContent = "Incorrect PIN.";
  } finally {
    if (loginFx.isUnlocked()) loginBtn.disabled = false;
    loginBtn.textContent = "Enter";
  }
}

loginBtn.addEventListener("click", () => {
  if (!loginFx.isUnlocked()) return;
  verifyAndEnter(me, pinInput.value.trim());
});

pinInput.addEventListener("keydown", (e) => {
  if (!loginFx.isUnlocked()) return;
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

const hasSavedSession = Boolean(roomPin && (me === "abhi" || me === "pratishtha"));
if (!hasSavedSession) {
  loginFx.startChain();
  loginFx.startPhysics();
} else {
  // Keep snowflake overlay active while all live Firebase streams initialize
  startChat({ verifyPinInBackground: true });
}

async function startChat({ verifyPinInBackground = false } = {}) {
  showAppLoader();
  partner = me === "abhi" ? "pratishtha" : "abhi";
  loginScreen.classList.add("hidden");
  loginFx.stopAll();
  appScreen.classList.remove("hidden");
  document.getElementById("partner-name").textContent = USERS[partner].name;
  document.getElementById("typing-text").textContent = `${USERS[partner].name} is typing...`;

  // Clean up any leftover chat cache entry from previous versions
  try { localStorage.removeItem(`c4t_cache_${roomPin}`); } catch (_) {}

  // Start all live Firebase streams and UI controllers in parallel behind the snowflake loader
  setupMessagesStream();
  setupAvatars();
  setupNicknames();
  setupSearch();
  setupGifPicker();
  setupGifFavorites();

  presence.start({
    roomPin,
    me,
    partner,
    getLatestMsgTs: () => latestMsgTs,
    onInitialUnreadCutoff: (ts) => {
      if (unreadBarDismissed) return;
      unreadCutoffTs = ts;
      if (initialRenderComplete && allMsgs.size > 0) renderMessages();
    },
    onHiddenCutoff: () => {
      if (unreadCutoffTs === null && latestMsgTs > 0) {
        unreadCutoffTs = latestMsgTs;
      }
    },
    onPartnerUpdate: (p, onlineNow) => {
      const dot = document.getElementById("status-dot");
      const statusText = document.getElementById("partner-status");
      const typingBar = document.getElementById("typing-indicator");

      if (onlineNow) {
        dot.className = "dot online";
        statusText.textContent = "Online";
      } else {
        dot.className = "dot offline";
        statusText.textContent = p.lastSeen ? `Last seen ${formatTime(p.lastSeen)}` : "Offline";
      }

      if (p.typing && onlineNow) {
        typingBar.classList.remove("hidden");
      } else {
        typingBar.classList.add("hidden");
      }

      if (initialRenderComplete) updateSeenTag();
      markBootPartReady("presence");
    }
  });

  // Verify saved PIN in the background; only kick back to login if Firebase explicitly rejects it
  if (verifyPinInBackground) {
    get(ref(db, `chats/${roomPin}/pinned`)).catch((err) => {
      const code = String(err?.code || err?.message || "");
      if (code.includes("PERMISSION_DENIED") || code.includes("permission_denied")) {
        localStorage.removeItem("c4t_pin");
        window.location.reload();
      }
    });
  }

  initLogoutIce({
    triggerEl: document.getElementById("logout-brand-trigger"),
    onBeforeShatter: performCleanLogout,
    onLogoutComplete: () => window.location.reload()
  });

  if (isStandaloneApp()) {
    setupPushNotifications();
  }
}

// Cleanly marks offline, stops heartbeats, and clears saved login session while the ice shatters
async function performCleanLogout() {
  clearTimeout(typingTimeout);
  try {
    if (roomPin) localStorage.removeItem(`c4t_cache_${roomPin}`);
    localStorage.removeItem("c4t_pin");
    localStorage.removeItem("c4t_user");
  } catch (_) {}

  await presence.goOfflineForLogout();
}

// Profile Pictures Sync & Upload
function setupAvatars() {
  onValue(ref(db, `chats/${roomPin}/avatars`), (snap) => {
    avatars = snap.val() || {};
    if (initialRenderComplete) {
      renderMessages();
    }
    if (!searchUserDropdown.classList.contains("hidden")) {
      renderSearchUserOptions();
    }
    if (searchScreen.classList.contains("open") && getSearchQueryText().trim() && !searchDebounceTimer) {
      runSearch();
    }
    markBootPartReady("avatars");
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

    if (initialRenderComplete) {
      renderMessages();
    }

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
    markBootPartReady("nicknames");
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
  unreadBarDismissed = true;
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
    if (initialRenderComplete) {
      renderMessages();
    }
  });
}

// Date-Bucketed Messages Stream, Sticky Bottom & Sequential Scroll History
function setupMessagesStream() {
  const msgsRef = ref(db, `chats/${roomPin}/messages`);
  const liveQuery = query(msgsRef, orderByKey(), limitToLast(LIVE_DATE_BUCKETS));

  onValue(liveQuery, (snap) => {
    const isFirstLiveSnap = !initialLoadDone;

    if (isFirstLiveSnap && snap.size < LIVE_DATE_BUCKETS) {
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
      latestMsgTs = sorted[sorted.length - 1].ts || presence.getServerNow();
      presence.markAsRead(latestMsgTs);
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

    if (isFirstLiveSnap) {
      initialLoadDone = true;
      // If the latest 2 days have very few messages, fetch older days before the first single render
      if (allMsgs.size < 18 && hasMoreHistory && !isLoadingHistory && oldestLoadedDateKey) {
        loadOlderMessages({ skipRender: true }).finally(() => markBootPartReady("messages"));
      } else {
        markBootPartReady("messages");
      }
      return;
    }

    if (initialRenderComplete) {
      renderMessages({
        forceBottom: addedOwnMsg,
        smoothScroll: addedIds.size > 0 && !addedOwnMsg,
        addedIds
      });
      updateNewMsgsPill();
    }

    if (searchScreen.classList.contains("open") && getSearchQueryText().trim() && !searchDebounceTimer) {
      runSearch();
    }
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

async function loadOlderMessages({ skipRender = false } = {}) {
  if (!oldestLoadedDateKey) return;

  isLoadingHistory = true;
  if (!skipRender) updateHistoryStatus(allMsgs.size);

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
    if (!skipRender) {
      renderMessages({ preserveScroll: true, prevScrollHeight, prevScrollTop });
    }
  } catch (_) {
    isLoadingHistory = false;
    if (!skipRender) updateHistoryStatus(allMsgs.size);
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
    return `<img class="msg-avatar ${mineClass}" src="${avatars[sender]}" alt="${userInfo.name}" decoding="async" ${titleAttr} />`;
  }
  const initial = userInfo.name.charAt(0).toUpperCase();
  return `<div class="msg-avatar ${mineClass}" style="background:${userInfo.color}" ${titleAttr}>${initial}</div>`;
}

function renderReplyAvatarHtml(sender) {
  const userInfo = USERS[sender] || { name: sender, color: "#5865f2" };
  if (avatars[sender]) {
    return `<img class="reply-avatar" src="${avatars[sender]}" alt="${userInfo.name}" decoding="async" />`;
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
    const isGif = isGifUrl(msg.image);

    let imgEl;
    if (keepExistingImg) {
      imgEl = existingImg;
    } else {
      imgEl = document.createElement("img");
      imgEl.className = isGif ? "msg-img msg-gif" : "msg-img";
      imgEl.src = msg.image;
      imgEl.alt = isGif ? "GIF" : "Attachment";
      imgEl.loading = "lazy";
      imgEl.decoding = "async";
      imgEl.addEventListener("load", () => {
        if (isPinnedToBottom) snapToBottom(false);
      });
    }

    // Wrap GIFs so the top-right hover star can favorite/unfavorite directly from chat
    if (isGif) {
      const wrap = document.createElement("div");
      wrap.className = "msg-gif-wrap";
      wrap.appendChild(imgEl);
      wrap.appendChild(
        createGifFavButton({
          url: msg.image,
          preview: msg.image,
          title: "GIF"
        })
      );
      slot.replaceWith(wrap);
    } else {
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
      !e.target.closest("a, .msg-avatar.mine, .reply-context-row, .gif-fav-btn")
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

    // Toggle favorite on in-chat GIFs without opening the action bar
    const favBtn = e.target.closest(".gif-fav-btn");
    if (favBtn && currentMsg.image && isGifUrl(currentMsg.image)) {
      e.stopPropagation();
      const imgEl = favBtn.closest(".msg-gif-wrap")?.querySelector("img");
      toggleFavoriteGif({
        url: currentMsg.image,
        preview: currentMsg.image,
        title: "GIF",
        w: imgEl?.naturalWidth || 200,
        h: imgEl?.naturalHeight || 150
      });
      return;
    }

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
  const partnerLastRead = presence.getPartnerPresence().lastReadTs || 0;
  const shouldShow = lastMsg && lastMsg.sender === me && partnerLastRead >= lastMsg.ts;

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

// Slide-In Search Page (Filter Tag, User Dropdown & 25-Per-Page Pagination)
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

  const nextText = getSearchQueryText();
  searchInput.value = FILTER_SENTINEL + nextText;
  updateSearchFilterTagUI();
  updateSearchClearBtn();
  searchInput.focus();
  const endPos = searchInput.value.length;
  try { searchInput.setSelectionRange(endPos, endPos); } catch (_) {}

  clearTimeout(searchDebounceTimer);
  searchDebounceTimer = null;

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
    closeGifPicker();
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

  searchFilterBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const willOpen = searchFilterMenu.classList.contains("hidden");
    closeSearchDropdowns();
    if (willOpen) {
      searchFilterMenu.classList.remove("hidden");
      searchFilterBtn.setAttribute("aria-expanded", "true");
    }
  });

  searchFilterMenu.addEventListener("click", (e) => {
    const item = e.target.closest("[data-filter]");
    if (!item) return;
    e.stopPropagation();
    if (item.dataset.filter === "from") {
      activateFromFilterPending();
    }
  });

  searchUserList.addEventListener("click", (e) => {
    const opt = e.target.closest(".search-user-option");
    if (!opt) return;
    e.stopPropagation();
    selectFromFilterUser(opt.dataset.user);
  });

  searchFilterTag.addEventListener("click", (e) => {
    e.stopPropagation();
    if (searchFilterMode === "none") return;
    searchFilterMenu.classList.add("hidden");
    renderSearchUserOptions();
    searchUserDropdown.classList.remove("hidden");
    searchInput.focus();
  });

  searchInput.addEventListener("click", () => {
    if (searchFilterMode !== "none" && searchInput.value.startsWith(FILTER_SENTINEL)) {
      if (searchInput.selectionStart === 0 && searchInput.selectionEnd === 0) {
        searchInput.setSelectionRange(1, 1);
      }
    }
  });

  searchInput.addEventListener("input", () => {
    if (searchFilterMode !== "none" && !searchInput.value.includes(FILTER_SENTINEL)) {
      clearSearchFilter(true);
      try { searchInput.setSelectionRange(0, 0); } catch (_) {}
      return;
    }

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
    const mediaLabel = isGifUrl(msg.image) ? "🎞️ GIF" : "📷 Image";
    const bodyHtml = msg.text
      ? `${highlightOrderedMatches(msg.text, currentSearchTerms)}${msg.edited ? '<span class="edited-tag">(edited)</span>' : ""}`
      : `<span class="search-img-label">${mediaLabel}</span>`;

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
          msgText: msg.text || mediaLabel,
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
  replyingTo = {
    id: msg.id,
    sender: msg.sender,
    text: msg.text || (isGifUrl(msg.image) ? "🎞️ GIF" : "📷 Image")
  };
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

// Image Compression, Clipboard Paste & Drag-and-Drop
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

// KLIPY GIF Picker (Desktop Popover + Mobile Bottom Slider + Synced Favorites)
const STAR_ICON_SVG = `
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon>
  </svg>`;

const favoriteGifs = new Map(); // favKey -> { url, preview, title, w, h, addedAt }
let gifOpen = false;
let gifActiveTab = "trending"; // "trending" | "favorites"
let gifPage = 1;
let gifHasNext = false;
let gifLoading = false;
let gifActiveQuery = "";
let gifSearchTimer = null;
let gifReqSeq = 0;
let gifColEls = [];
let gifColHeights = [];
let gifLoadedOnce = false;

function getGifEndpoint() {
  return `${WORKER_URL.replace(/\/+$/, "")}/gif`;
}

// Deterministic Firebase-safe key for deduplicating favorite GIFs by URL
function hashGifKey(url) {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < url.length; i++) {
    const ch = url.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `g_${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}`;
}

function createGifFavButton(item) {
  const favKey = hashGifKey(item.url);
  const isFav = favoriteGifs.has(favKey);
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `gif-fav-btn${isFav ? " is-fav" : ""}`;
  btn.dataset.favKey = favKey;
  btn.title = isFav ? "Remove from Favorites" : "Add to Favorites";
  btn.setAttribute("aria-label", btn.title);
  btn.setAttribute("aria-pressed", String(isFav));
  btn.innerHTML = STAR_ICON_SVG;
  return btn;
}

function syncAllGifStarButtons() {
  document.querySelectorAll(".gif-fav-btn[data-fav-key]").forEach((btn) => {
    const isFav = favoriteGifs.has(btn.dataset.favKey);
    btn.classList.toggle("is-fav", isFav);
    const label = isFav ? "Remove from Favorites" : "Add to Favorites";
    btn.title = label;
    btn.setAttribute("aria-label", label);
    btn.setAttribute("aria-pressed", String(isFav));
  });

  if (gifFavCount) {
    const count = favoriteGifs.size;
    gifFavCount.textContent = String(count);
    gifFavCount.classList.toggle("hidden", count === 0);
  }
}

function setupGifFavorites() {
  onValue(ref(db, `chats/${roomPin}/gifFavorites/${me}`), (snap) => {
    favoriteGifs.clear();
    const val = snap.val();
    if (val && typeof val === "object") {
      for (const [key, item] of Object.entries(val)) {
        if (item && typeof item.url === "string") {
          favoriteGifs.set(key, item);
        }
      }
    }
    syncAllGifStarButtons();
    if (gifOpen && gifActiveTab === "favorites" && !gifSearchInput.value.trim()) {
      renderFavoriteGifsView();
    }
  });
}

async function toggleFavoriteGif(item) {
  if (!item || !item.url || !roomPin || !me) return;
  const favKey = hashGifKey(item.url);
  const favRef = ref(db, `chats/${roomPin}/gifFavorites/${me}/${favKey}`);

  if (favoriteGifs.has(favKey)) {
    favoriteGifs.delete(favKey);
    syncAllGifStarButtons();
    if (gifOpen && gifActiveTab === "favorites" && !gifSearchInput.value.trim()) {
      renderFavoriteGifsView();
    }
    await set(favRef, null).catch(() => {});
  } else {
    const record = {
      url: item.url,
      preview: item.preview || item.url,
      title: String(item.title || "GIF").slice(0, 200),
      w: Number(item.w) || 200,
      h: Number(item.h) || 150,
      addedAt: serverTimestamp()
    };
    favoriteGifs.set(favKey, { ...record, addedAt: presence.getServerNow() });
    syncAllGifStarButtons();
    await set(favRef, record).catch(() => {});
  }
}

function resetGifMasonryColumns() {
  const colCount = isHoverDevice() ? 3 : 2;
  gifMasonry.innerHTML = "";
  gifColEls = [];
  gifColHeights = [];
  for (let i = 0; i < colCount; i++) {
    const col = document.createElement("div");
    col.className = "gif-col";
    gifMasonry.appendChild(col);
    gifColEls.push(col);
    gifColHeights.push(0);
  }
}

function appendGifItemsToMasonry(items) {
  if (gifColEls.length === 0) resetGifMasonryColumns();
  const frags = gifColEls.map(() => document.createDocumentFragment());

  for (const item of items) {
    const rawW = Number(item.w) || 200;
    const rawH = Number(item.h) || 150;
    const ratioHOverW = Math.max(0.55, Math.min(1.45, rawH / rawW));

    const tile = document.createElement("div");
    tile.className = "gif-tile";
    tile.role = "button";
    tile.tabIndex = 0;
    tile.dataset.gifUrl = item.url;
    tile.dataset.gifPreview = item.preview || item.url;
    tile.dataset.gifTitle = item.title || "GIF";
    tile.dataset.gifW = String(rawW);
    tile.dataset.gifH = String(rawH);
    tile.title = item.title || "Send GIF";
    tile.style.aspectRatio = `1 / ${ratioHOverW.toFixed(3)}`;

    const img = document.createElement("img");
    img.src = item.preview || item.url;
    img.alt = item.title || "GIF";
    img.loading = "lazy";
    img.decoding = "async";
    img.addEventListener("load", () => img.classList.add("loaded"), { once: true });

    tile.appendChild(img);
    tile.appendChild(createGifFavButton(item));

    // Place each tile into whichever masonry column is currently shortest
    let shortestIdx = 0;
    for (let i = 1; i < gifColHeights.length; i++) {
      if (gifColHeights[i] < gifColHeights[shortestIdx]) shortestIdx = i;
    }
    frags[shortestIdx].appendChild(tile);
    gifColHeights[shortestIdx] += ratioHOverW;
  }

  frags.forEach((frag, idx) => gifColEls[idx].appendChild(frag));
}

function setGifTabUI(tab) {
  gifActiveTab = tab;
  const isFavTab = tab === "favorites";
  gifTabTrending.classList.toggle("active", !isFavTab);
  gifTabTrending.setAttribute("aria-selected", String(!isFavTab));
  gifTabFavorites.classList.toggle("active", isFavTab);
  gifTabFavorites.setAttribute("aria-selected", String(isFavTab));
}

function renderFavoriteGifsView() {
  gifReqSeq += 1;
  gifLoading = false;
  gifHasNext = false;
  gifGridWrap.scrollTop = 0;
  resetGifMasonryColumns();
  gifSectionLabel.textContent = "FAVORITE GIFS";

  const favList = Array.from(favoriteGifs.values()).sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
  if (favList.length === 0) {
    gifStatus.textContent = "No favorite GIFs yet — tap the ★ on any GIF to save it here";
    return;
  }

  appendGifItemsToMasonry(favList);
  gifStatus.textContent = "";
}

function closeGifPicker() {
  if (!gifOpen || !gifPicker) return;
  gifOpen = false;
  gifPicker.classList.remove("open");
  gifPicker.setAttribute("aria-hidden", "true");
  gifBtn.classList.remove("active");
  gifBtn.setAttribute("aria-expanded", "false");
  gifSearchInput.blur();
}

function openGifPicker() {
  if (gifOpen || !gifPicker) return;
  gifOpen = true;
  setSelectedRow(null);

  // On mobile, close the soft keyboard cleanly and do NOT auto-open it for search
  if (!isHoverDevice()) {
    msgInput.blur();
  }

  gifPicker.classList.add("open");
  gifPicker.setAttribute("aria-hidden", "false");
  gifBtn.classList.add("active");
  gifBtn.setAttribute("aria-expanded", "true");

  if (gifActiveTab === "favorites" && !gifSearchInput.value.trim()) {
    renderFavoriteGifsView();
  } else if (!gifLoadedOnce) {
    fetchKlipyGifs(gifSearchInput.value.trim(), 1, true);
  }

  // Only auto-focus search on desktop/Windows; mobile opens as a keyboard-free bottom slider
  if (isHoverDevice()) {
    setTimeout(() => gifSearchInput.focus(), 80);
  }
}

async function fetchKlipyGifs(queryText, page = 1, reset = false) {
  if (typeof WORKER_URL !== "string" || !WORKER_URL.startsWith("http")) {
    gifStatus.textContent = "Worker URL not configured.";
    return;
  }

  const seq = ++gifReqSeq;
  gifLoading = true;
  gifActiveQuery = queryText;

  if (reset) {
    resetGifMasonryColumns();
    gifGridWrap.scrollTop = 0;
    gifPage = 1;
    gifHasNext = false;
    gifSectionLabel.textContent = queryText ? `RESULTS FOR "${queryText.toUpperCase()}"` : "TRENDING GIFS";
  }
  gifStatus.textContent = reset ? "Loading GIFs..." : "Loading more...";

  try {
    const params = new URLSearchParams({
      page: String(page),
      per_page: isHoverDevice() ? "30" : "24",
      cid: `c4t_${me || "guest"}`
    });
    if (queryText) params.set("q", queryText);

    const res = await fetch(`${getGifEndpoint()}?${params.toString()}`);
    if (seq !== gifReqSeq) return;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const data = await res.json();
    if (seq !== gifReqSeq) return;

    const items = Array.isArray(data.items) ? data.items : [];
    gifPage = data.page || page;
    gifHasNext = Boolean(data.hasNext);
    gifLoadedOnce = true;

    if (items.length === 0 && reset) {
      gifStatus.textContent = queryText ? "No GIFs found" : "Could not load trending GIFs";
      return;
    }

    appendGifItemsToMasonry(items);
    const totalShown = gifColEls.reduce((sum, col) => sum + col.children.length, 0);
    gifStatus.textContent = gifHasNext ? "" : (totalShown > 0 ? "End of results" : "");
  } catch (_) {
    if (seq === gifReqSeq) {
      gifStatus.textContent = "Could not reach KLIPY right now.";
    }
  } finally {
    if (seq === gifReqSeq) {
      gifLoading = false;
    }
  }
}

async function sendGifMessage(gifUrl) {
  if (!gifUrl || isSendingImage) return;
  closeGifPicker();
  dismissUnreadBar();

  const nowDateKey = getDateKey(presence.getServerNow());
  const newMsgRef = push(ref(db, `chats/${roomPin}/messages/${nowDateKey}`));
  const replySnapshot = replyingTo;

  const payload = {
    sender: me,
    text: "",
    image: gifUrl,
    ts: serverTimestamp()
  };
  if (replySnapshot) payload.replyTo = replySnapshot;

  clearContext();
  await set(newMsgRef, payload);

  let isPartnerOnline = presence.isPartnerActuallyOnline();
  if (!isPartnerOnline) {
    isPartnerOnline = await presence.fetchPartnerOnlineLive();
  }
  const partnerToken = presence.getPartnerToken();

  if (partnerToken && !isPartnerOnline && typeof WORKER_URL === "string" && WORKER_URL.startsWith("http")) {
    fetch(WORKER_URL, {
      method: "POST",
      keepalive: true,
      headers: { "Content-Type": "text/plain;charset=UTF-8" },
      body: JSON.stringify({
        token: partnerToken,
        title: USERS[me].name,
        body: "🎞️ Sent a GIF",
        url: location.href,
        tag: `chat4two-${me}`
      })
    }).catch(() => {});
  }
}

function setupGifPicker() {
  if (!gifBtn || !gifPicker) return;

  gifBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (gifOpen) closeGifPicker();
    else openGifPicker();
  });

  gifCloseBtn.addEventListener("click", closeGifPicker);

  gifTabTrending.addEventListener("click", () => {
    setGifTabUI("trending");
    clearTimeout(gifSearchTimer);
    fetchKlipyGifs(gifSearchInput.value.trim(), 1, true);
  });

  gifTabFavorites.addEventListener("click", () => {
    setGifTabUI("favorites");
    clearTimeout(gifSearchTimer);
    gifSearchInput.value = "";
    gifSearchClear.classList.add("hidden");
    renderFavoriteGifsView();
  });

  gifSearchInput.addEventListener("input", () => {
    const q = gifSearchInput.value.trim();
    gifSearchClear.classList.toggle("hidden", !gifSearchInput.value);
    clearTimeout(gifSearchTimer);

    // Typing a query searches KLIPY; clearing it returns to whichever tab is active
    if (!q && gifActiveTab === "favorites") {
      renderFavoriteGifsView();
      return;
    }

    if (q && gifActiveTab === "favorites") {
      setGifTabUI("trending");
    }

    gifSearchTimer = setTimeout(() => {
      fetchKlipyGifs(q, 1, true);
    }, 380);
  });

  gifSearchClear.addEventListener("click", () => {
    gifSearchInput.value = "";
    gifSearchClear.classList.add("hidden");
    clearTimeout(gifSearchTimer);
    if (gifActiveTab === "favorites") {
      renderFavoriteGifsView();
    } else {
      fetchKlipyGifs("", 1, true);
    }
    if (isHoverDevice()) gifSearchInput.focus();
  });

  gifMasonry.addEventListener("click", (e) => {
    const tile = e.target.closest(".gif-tile");
    if (!tile || !tile.dataset.gifUrl) return;

    // Clicking the top-right star toggles favorite without sending the GIF
    if (e.target.closest(".gif-fav-btn")) {
      e.stopPropagation();
      toggleFavoriteGif({
        url: tile.dataset.gifUrl,
        preview: tile.dataset.gifPreview,
        title: tile.dataset.gifTitle,
        w: Number(tile.dataset.gifW) || 200,
        h: Number(tile.dataset.gifH) || 150
      });
      return;
    }

    sendGifMessage(tile.dataset.gifUrl);
  });

  gifMasonry.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const tile = e.target.closest(".gif-tile");
    if (!tile || e.target.closest(".gif-fav-btn") || !tile.dataset.gifUrl) return;
    e.preventDefault();
    sendGifMessage(tile.dataset.gifUrl);
  });

  // Auto-load next page near the bottom when browsing KLIPY
  gifGridWrap.addEventListener("scroll", () => {
    if (gifActiveTab === "favorites" || gifLoading || !gifHasNext) return;
    const nearEnd = gifGridWrap.scrollHeight - gifGridWrap.scrollTop - gifGridWrap.clientHeight < 160;
    if (nearEnd) {
      fetchKlipyGifs(gifActiveQuery, gifPage + 1, false);
    }
  });

  // On mobile, tapping the message input closes the bottom GIF slider so the keyboard replaces it cleanly
  msgInput.addEventListener("focus", () => {
    if (gifOpen && !isHoverDevice()) {
      closeGifPicker();
    }
  });

  // Close picker on outside tap or Escape
  document.addEventListener("pointerdown", (e) => {
    if (gifOpen && !e.target.closest("#gif-picker") && !e.target.closest("#gif-btn")) {
      closeGifPicker();
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && gifOpen) {
      closeGifPicker();
    }
  });
}

// Sending & Typing State
function autoResizeInput() {
  msgInput.style.height = "auto";
  msgInput.style.height = Math.min(msgInput.scrollHeight, 110) + "px";
  if (isPinnedToBottom) snapToBottom(false);
}

msgInput.addEventListener("input", () => {
  autoResizeInput();
  presence.setTyping(true);
  clearTimeout(typingTimeout);
  typingTimeout = setTimeout(() => presence.setTyping(false), 2200);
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
  presence.setTyping(false);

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

  const nowDateKey = getDateKey(presence.getServerNow());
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
  let isPartnerOnline = presence.isPartnerActuallyOnline();
  if (!isPartnerOnline) {
    isPartnerOnline = await presence.fetchPartnerOnlineLive();
  }
  const partnerToken = presence.getPartnerToken();

  if (!partnerToken) {
    console.warn("[push] skipped: partnerToken is empty");
  } else if (isPartnerOnline) {
    console.log("[push] skipped: partner is online");
  } else if (typeof WORKER_URL === "string" && WORKER_URL.startsWith("http")) {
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

// Push Notification Token Registration (App-only)
async function setupPushNotifications() {
  const notifBtn = document.getElementById("notif-btn");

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
        notifBtn.classList.add("hidden");
      }
    } catch (_) {}
  };

  notifBtn.addEventListener("click", () => registerToken(true));

  if (Notification.permission === "granted") {
    registerToken(false);
    clearDeliveredNotifications();
  }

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
