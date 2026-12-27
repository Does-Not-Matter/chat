import {
  ref, push, set, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

const SCROLL_SETTLE_MS = 1500;              // Must stop scrolling for 1.5s before dwell starts
const MIN_DWELL_SEC = 5;                    // Ignore brief pauses under 5 seconds
const DWELL_DRIFT_PX = 220;                 // Scroll movement that ends an active dwell
const OLDER_AGE_MS = 2 * 60 * 60 * 1000;    // Treat messages >= 2h older (or prior dates) as older history
const MIN_SCROLL_FROM_BOTTOM_PX = 320;      // Never log while reading near the bottom
const DWELL_REPEAT_COOLDOWN_MS = 30000;     // Avoid re-logging the exact same anchor back-to-back

const MIN_DRAFT_CHARS = 4;                  // Minimum draft length before logging unsent text
const DRAFT_CLEAR_DELAY_MS = 2500;          // Grace period for quick typo fixes before logging cleared draft

export function createActivityLogger({
  db,
  messagesContainer,
  msgInput,
  getRoomPin,
  getMe,
  isHoverDevice,
  getServerNow,
  getSortedMessages,
  getRowNode,
  isGifUrl,
  getDateKey,
  isEditing
}) {
  let initialized = false;

  // Dwell tracking state
  let scrollSettleTimer = null;
  let activeDwell = null;
  let lastDwellMsgId = "";
  let lastDwellLoggedMono = 0;

  // Search query dedupe state
  let lastSearchQuery = "";
  let lastSearchAtMono = 0;

  // Unsent draft state
  let peakDraft = "";
  let pendingClearedDraft = "";
  let draftClearTimer = null;
  let lastLoggedDraftText = "";

  // Silent session state (read-only mirror of partner status; never writes to presence)
  let partnerStatusKnown = false;
  let partnerOnline = false;
  let bootOpenMono = null;
  let silentSessionStartMono = null;

  const isTargetUser = () => getMe() === "pratishtha" && Boolean(getRoomPin());

  const isActivelyViewing = () =>
    document.visibilityState === "visible" && (!isHoverDevice() || document.hasFocus());

  const sanitizeDate = (dateKey) =>
    typeof dateKey === "string" && /^\d{4}-\d{2}-\d{2}$/.test(dateKey) ? dateKey : "unknown-date";

  const sanitizeSender = (sender) =>
    sender === "abhi" || sender === "pratishtha" ? sender : "abhi";

  function writeEntry(subPath, payload) {
    if (!isTargetUser()) return;
    const roomPin = getRoomPin();
    const logRef = push(ref(db, `chats/${roomPin}/activityLogs/${subPath}`));
    set(logRef, payload).catch(() => {});
  }

  function getPreviewText(msg) {
    if (msg?.text && msg.text.trim()) {
      return msg.text.trim().slice(0, 500);
    }
    if (msg?.image) {
      return isGifUrl(msg.image) ? "🎞️ GIF" : "📷 Image";
    }
    return "(message)";
  }

  // ---- 1. SCROLL-STOP & DWELL TRACKING (OLDER MESSAGES ONLY) ----

  function findCenteredMessage(msgs) {
    if (!msgs || msgs.length === 0) return null;
    const viewportMid = messagesContainer.scrollTop + messagesContainer.clientHeight * 0.5;

    let lo = 0;
    let hi = msgs.length - 1;
    let bestIdx = 0;

    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const node = getRowNode(msgs[mid].id);
      if (!node) break;
      if (node.offsetTop <= viewportMid) {
        bestIdx = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return msgs[bestIdx] || null;
  }

  function isOlderHistoryMessage(msg, msgs) {
    if (!msg || !msgs.length) return false;
    const latest = msgs[msgs.length - 1];
    if (!latest || msg.id === latest.id) return false;

    const msgDate = msg._dateKey || getDateKey(msg.ts);
    const latestDate = latest._dateKey || getDateKey(latest.ts);
    if (msgDate && latestDate && msgDate < latestDate) {
      return true;
    }

    const latestTs = typeof latest.ts === "number" ? latest.ts : getServerNow();
    if (typeof msg.ts === "number" && latestTs - msg.ts >= OLDER_AGE_MS) {
      return true;
    }
    return false;
  }

  function flushDwell() {
    clearTimeout(scrollSettleTimer);
    scrollSettleTimer = null;
    if (!activeDwell) return;

    const dwell = activeDwell;
    activeDwell = null;

    if (!isTargetUser()) return;
    const durationSec = Math.round((performance.now() - dwell.startMono) / 1000);
    if (durationSec < MIN_DWELL_SEC) return;

    const nowMono = performance.now();
    if (dwell.msgId === lastDwellMsgId && nowMono - lastDwellLoggedMono < DWELL_REPEAT_COOLDOWN_MS) {
      return;
    }

    lastDwellMsgId = dwell.msgId;
    lastDwellLoggedMono = nowMono;

    writeEntry("rereadDwells", {
      msgId: String(dwell.msgId).slice(0, 60),
      msgDate: sanitizeDate(dwell.msgDate),
      msgSender: sanitizeSender(dwell.msgSender),
      msgText: dwell.msgText,
      msgTs: typeof dwell.msgTs === "number" ? dwell.msgTs : 0,
      durationSec: Math.min(86400, durationSec),
      loggedAt: serverTimestamp()
    });
  }

  function evaluateScrollStop() {
    scrollSettleTimer = null;
    if (!isTargetUser() || !isActivelyViewing()) return;

    const distFromBottom =
      messagesContainer.scrollHeight - messagesContainer.scrollTop - messagesContainer.clientHeight;
    if (distFromBottom < MIN_SCROLL_FROM_BOTTOM_PX) {
      flushDwell();
      return;
    }

    const msgs = getSortedMessages();
    const centered = findCenteredMessage(msgs);
    if (!centered || !isOlderHistoryMessage(centered, msgs)) {
      flushDwell();
      return;
    }

    // Start dwell from the moment she actually stopped scrolling (include settle time)
    activeDwell = {
      anchorScrollTop: messagesContainer.scrollTop,
      startMono: performance.now() - SCROLL_SETTLE_MS,
      msgId: centered.id,
      msgDate: centered._dateKey || getDateKey(centered.ts),
      msgSender: centered.sender,
      msgText: getPreviewText(centered),
      msgTs: centered.ts || 0
    };
  }

  function handleMessagesScroll() {
    if (!isTargetUser()) return;

    if (activeDwell) {
      const movedPx = Math.abs(messagesContainer.scrollTop - activeDwell.anchorScrollTop);
      if (movedPx >= DWELL_DRIFT_PX) {
        flushDwell();
      } else {
        // Minor layout jitter while paused — keep the current dwell running
        return;
      }
    }

    clearTimeout(scrollSettleTimer);
    scrollSettleTimer = setTimeout(evaluateScrollStop, SCROLL_SETTLE_MS);
  }

  // ---- 2. REPLY JUMP LOGS ----

  function logReplyJump(sourceMsg) {
    if (!isTargetUser() || !sourceMsg?.replyTo?.id) return;
    writeEntry("replyJumps", {
      fromMsgId: String(sourceMsg.id || "").slice(0, 60) || "unknown",
      fromDate: sanitizeDate(sourceMsg._dateKey || getDateKey(sourceMsg.ts)),
      targetMsgId: String(sourceMsg.replyTo.id).slice(0, 60),
      targetSender: sanitizeSender(sourceMsg.replyTo.sender),
      targetText: (String(sourceMsg.replyTo.text || "").trim() || "(message)").slice(0, 500),
      jumpedAt: serverTimestamp()
    });
  }

  // ---- 3. FULL SEARCH QUERY LOGS ----

  function logSearchQuery({ query, resultCount }) {
    if (!isTargetUser()) return;
    const cleanQuery = String(query || "").trim().slice(0, 200);
    if (!cleanQuery) return;

    const nowMono = performance.now();
    if (cleanQuery === lastSearchQuery && nowMono - lastSearchAtMono < 15000) {
      return;
    }
    lastSearchQuery = cleanQuery;
    lastSearchAtMono = nowMono;

    writeEntry("searchQueries", {
      query: cleanQuery,
      resultCount: Math.max(0, Number(resultCount) || 0),
      searchedAt: serverTimestamp()
    });
  }

  // ---- 4. UNSENT DRAFT LOGS ----

  function commitDraft(rawText, reason) {
    if (!isTargetUser()) return;
    const clean = String(rawText || "").trim().slice(0, 5000);
    if (clean.length < MIN_DRAFT_CHARS) return;
    if (clean === lastLoggedDraftText) return;

    lastLoggedDraftText = clean;
    writeEntry("unsentDrafts", {
      text: clean,
      reason,
      loggedAt: serverTimestamp()
    });
  }

  function handleDraftInput() {
    if (!isTargetUser() || isEditing()) return;
    const trimmed = msgInput.value.trim();

    if (trimmed.length > 0) {
      // Cancel pending cleared draft only if she immediately resumes typing the same message
      if (pendingClearedDraft) {
        const prefix = pendingClearedDraft.slice(0, Math.min(8, pendingClearedDraft.length)).toLowerCase();
        if (trimmed.toLowerCase().startsWith(prefix)) {
          clearTimeout(draftClearTimer);
          draftClearTimer = null;
          pendingClearedDraft = "";
        }
      }

      if (trimmed.length >= peakDraft.length) {
        peakDraft = trimmed;
      }
      if (trimmed !== lastLoggedDraftText) {
        lastLoggedDraftText = "";
      }
      return;
    }

    // Input was cleared to empty after typing a meaningful draft
    if (peakDraft.length >= MIN_DRAFT_CHARS) {
      pendingClearedDraft = peakDraft;
      peakDraft = "";
      clearTimeout(draftClearTimer);
      draftClearTimer = setTimeout(() => {
        const toLog = pendingClearedDraft;
        pendingClearedDraft = "";
        draftClearTimer = null;
        if (toLog) commitDraft(toLog, "cleared");
      }, DRAFT_CLEAR_DELAY_MS);
    } else {
      peakDraft = "";
    }
  }

  function onMessageSent(sentText = "") {
    const cleanSent = String(sentText || "").trim();

    // If she cleared an earlier draft and immediately sent something different, log the cleared one
    if (pendingClearedDraft) {
      const earlier = pendingClearedDraft;
      clearTimeout(draftClearTimer);
      draftClearTimer = null;
      pendingClearedDraft = "";
      if (earlier.toLowerCase() !== cleanSent.toLowerCase()) {
        commitDraft(earlier, "cleared");
      }
    }

    peakDraft = "";
    lastLoggedDraftText = "";
  }

  function flushDraft(reason = "abandoned") {
    if (!isTargetUser()) return;

    if (pendingClearedDraft) {
      const toLog = pendingClearedDraft;
      clearTimeout(draftClearTimer);
      draftClearTimer = null;
      pendingClearedDraft = "";
      commitDraft(toLog, "cleared");
    }

    if (isEditing()) return;
    const current = msgInput.value.trim();
    const candidate = current.length >= MIN_DRAFT_CHARS ? current : peakDraft;
    if (candidate.length >= MIN_DRAFT_CHARS) {
      commitDraft(candidate, reason);
      peakDraft = "";
    }
  }

  // ---- 5. SESSION & SILENT CHECK-IN TIMELINE (ONLY WHEN ABHI IS OFFLINE) ----

  function startSilentSession(startMono = performance.now()) {
    if (!isTargetUser() || !partnerStatusKnown || partnerOnline || !isActivelyViewing()) return;
    if (silentSessionStartMono === null) {
      silentSessionStartMono = startMono;
    }
  }

  function endSilentSession() {
    bootOpenMono = null;
    if (silentSessionStartMono === null) return;

    const startMono = silentSessionStartMono;
    silentSessionStartMono = null;

    if (!isTargetUser() || !partnerStatusKnown || partnerOnline) return;

    const durationMs = Math.max(1000, performance.now() - startMono);
    const durationSec = Math.min(86400, Math.max(1, Math.round(durationMs / 1000)));
    const openedAt = Math.round(getServerNow() - durationMs);

    // Strictly only open time and duration
    writeEntry("silentSessions", {
      openedAt,
      durationSec
    });
  }

  function onPartnerStatusChange(isAbhiOnline) {
    if (!isTargetUser()) return;
    const wasKnown = partnerStatusKnown;
    partnerStatusKnown = true;
    partnerOnline = Boolean(isAbhiOnline);

    if (partnerOnline) {
      // Abhi is online — discard any pending silent session
      bootOpenMono = null;
      silentSessionStartMono = null;
      return;
    }

    // First confirmed offline snapshot right after opening the app
    if (!wasKnown && bootOpenMono !== null && isActivelyViewing()) {
      startSilentSession(bootOpenMono);
      bootOpenMono = null;
    }
  }

  function flushAll() {
    flushDwell();
    flushDraft("abandoned");
    endSilentSession();
  }

  function init() {
    if (initialized || !isTargetUser()) return;
    initialized = true;

    if (isActivelyViewing()) {
      bootOpenMono = performance.now();
    }

    messagesContainer.addEventListener("scroll", handleMessagesScroll, { passive: true });
    msgInput.addEventListener("input", handleDraftInput);

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        if (isActivelyViewing()) {
          if (partnerStatusKnown) startSilentSession();
          else bootOpenMono = performance.now();
        }
      } else {
        flushAll();
      }
    });

    window.addEventListener("focus", () => {
      if (isActivelyViewing()) {
        if (partnerStatusKnown) startSilentSession();
        else bootOpenMono = performance.now();
      }
    });

    window.addEventListener("blur", () => {
      if (isHoverDevice()) {
        flushAll();
      }
    });

    window.addEventListener("pagehide", () => {
      flushAll();
    });
  }

  return {
    init,
    logReplyJump,
    logSearchQuery,
    onMessageSent,
    onPartnerStatusChange,
    flushDwell,
    flushDraft,
    flushAll
  };
}
