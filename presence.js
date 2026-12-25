// Live Presence, Server Clock Offset, Heartbeat, Typing & Clean Logout Offline Handling
import {
  ref, get, set, update, onValue, onDisconnect, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

const PRESENCE_HEARTBEAT_MS = 25000;
const PRESENCE_STALE_MS = 75000;

export function createPresenceManager({ db, isHoverDevice }) {
  let serverTimeOffset = 0;
  let partnerPresence = {};
  let partnerToken = null;
  let roomPin = "";
  let me = "";
  let partner = "";
  let myPresenceRef = null;
  let partnerPresenceRef = null;

  let isConnected = false;
  let myOnline = false;
  let isLoggingOut = false;
  let heartbeatTimer = null;
  let statusRefreshTimer = null;
  let presenceSeq = 0;
  let getLatestMsgTsFn = () => 0;

  onValue(ref(db, ".info/serverTimeOffset"), (snap) => {
    serverTimeOffset = snap.val() || 0;
  });

  function getServerNow() {
    return Date.now() + serverTimeOffset;
  }

  function isPartnerActuallyOnline(p = partnerPresence) {
    if (!p || p.online !== true) return false;
    if (typeof p.lastSeen === "number" && getServerNow() - p.lastSeen > PRESENCE_STALE_MS) {
      return false;
    }
    return true;
  }

  // On desktop, require window focus so a background tab doesn't hijack mobile offline status
  function isActivelyViewing() {
    return !isLoggingOut && document.visibilityState === "visible" && (!isHoverDevice() || document.hasFocus());
  }

  function stopHeartbeat() {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }

  function markAsRead(ts = getLatestMsgTsFn()) {
    if (!isLoggingOut && myPresenceRef && document.visibilityState === "visible" && ts > 0) {
      update(myPresenceRef, { lastReadTs: ts }).catch(() => {});
    }
  }

  function setTyping(isTyping) {
    if (isLoggingOut || !roomPin || !me) return;
    set(ref(db, `chats/${roomPin}/presence/${me}/typing`), Boolean(isTyping)).catch(() => {});
  }

  async function fetchPartnerOnlineLive() {
    if (!partnerPresenceRef) return false;
    try {
      const liveSnap = await get(partnerPresenceRef);
      return isPartnerActuallyOnline(liveSnap.val());
    } catch (_) {
      return false;
    }
  }

  async function start({
    roomPin: pin,
    me: userKey,
    partner: partnerKey,
    getLatestMsgTs,
    onInitialUnreadCutoff,
    onHiddenCutoff,
    onPartnerUpdate
  }) {
    roomPin = pin;
    me = userKey;
    partner = partnerKey;
    getLatestMsgTsFn = getLatestMsgTs || (() => 0);

    myPresenceRef = ref(db, `chats/${roomPin}/presence/${me}`);
    partnerPresenceRef = ref(db, `chats/${roomPin}/presence/${partner}`);
    const connectedRef = ref(db, ".info/connected");

    // Fetch initial read cutoff without blocking live online/status listeners
    get(myPresenceRef)
      .then((initialSnap) => {
        if (onInitialUnreadCutoff) onInitialUnreadCutoff(initialSnap.val()?.lastReadTs || 0);
      })
      .catch(() => {
        if (onInitialUnreadCutoff) onInitialUnreadCutoff(0);
      });

    const goOnline = async () => {
      if (isLoggingOut || !isConnected || !isActivelyViewing()) return;
      const seq = ++presenceSeq;
      try {
        // Arm onDisconnect BEFORE marking online so abrupt drops are always covered
        await onDisconnect(myPresenceRef).update({
          online: false,
          typing: false,
          lastSeen: serverTimestamp()
        });
        if (isLoggingOut || seq !== presenceSeq || !isConnected || !isActivelyViewing()) return;

        await update(myPresenceRef, {
          online: true,
          typing: false,
          lastSeen: serverTimestamp()
        });
        if (isLoggingOut || seq !== presenceSeq) return;

        myOnline = true;
        markAsRead();

        stopHeartbeat();
        heartbeatTimer = setInterval(() => {
          if (!isLoggingOut && isConnected && myOnline && isActivelyViewing()) {
            update(myPresenceRef, { lastSeen: serverTimestamp() }).catch(() => {});
          }
        }, PRESENCE_HEARTBEAT_MS);
      } catch (_) {}
    };

    const goOfflineClean = (recordUnreadCutoff = false) => {
      presenceSeq += 1;
      stopHeartbeat();

      if (recordUnreadCutoff && onHiddenCutoff) {
        onHiddenCutoff();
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
      if (isLoggingOut) return;
      isConnected = snap.val() === true;
      if (!isConnected) {
        stopHeartbeat();
        return;
      }

      if (isActivelyViewing()) {
        goOnline();
      } else {
        onDisconnect(myPresenceRef).cancel().catch(() => {});
        if (myOnline) goOfflineClean(false);
      }
    });

    document.addEventListener("visibilitychange", () => {
      if (isLoggingOut) return;
      if (document.visibilityState === "visible") {
        if (isActivelyViewing()) goOnline();
      } else {
        goOfflineClean(true);
      }
    });

    window.addEventListener("pagehide", () => {
      if (isLoggingOut) return;
      goOfflineClean(false);
    });

    window.addEventListener("focus", () => {
      if (isLoggingOut) return;
      if (isActivelyViewing()) goOnline();
    });

    // On desktop, going unfocused marks offline cleanly so a background window won't stick online
    window.addEventListener("blur", () => {
      if (isLoggingOut) return;
      if (isHoverDevice()) goOfflineClean(false);
    });

    // Self-heal only when actively viewing and not logging out
    onValue(myPresenceRef, (snap) => {
      if (isLoggingOut) return;
      const val = snap.val();
      if (isConnected && isActivelyViewing() && (!val || val.online !== true)) {
        goOnline();
      }
    });

    const emitPartnerStatus = () => {
      if (onPartnerUpdate) {
        onPartnerUpdate(partnerPresence, isPartnerActuallyOnline(partnerPresence));
      }
    };

    onValue(partnerPresenceRef, (snap) => {
      partnerPresence = snap.val() || {};
      emitPartnerStatus();
    });

    // Re-evaluate staleness & midnight date rollovers every 15s
    if (statusRefreshTimer) clearInterval(statusRefreshTimer);
    statusRefreshTimer = setInterval(emitPartnerStatus, 15000);

    onValue(ref(db, `chats/${roomPin}/tokens/${partner}`), (snap) => {
      partnerToken = snap.val();
    });
  }

  // Stops heartbeats/self-heal and writes a clean offline state before reloading to login
  async function goOfflineForLogout() {
    isLoggingOut = true;
    presenceSeq += 1;
    myOnline = false;
    stopHeartbeat();
    if (statusRefreshTimer) {
      clearInterval(statusRefreshTimer);
      statusRefreshTimer = null;
    }

    if (!myPresenceRef) return;

    const offlineWrite = Promise.allSettled([
      onDisconnect(myPresenceRef).cancel(),
      update(myPresenceRef, {
        online: false,
        typing: false,
        lastSeen: serverTimestamp()
      })
    ]);

    // Cap network wait so a weak connection never stalls logout
    await Promise.race([
      offlineWrite,
      new Promise((resolve) => setTimeout(resolve, 450))
    ]);
  }

  return {
    getServerNow,
    start,
    isPartnerActuallyOnline,
    fetchPartnerOnlineLive,
    getPartnerPresence: () => partnerPresence,
    getPartnerToken: () => partnerToken,
    markAsRead,
    setTyping,
    goOfflineForLogout
  };
}
