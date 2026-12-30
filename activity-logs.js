import {
  ref, push, set, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

const MIN_DRAFT_CHARS = 4;                  // Minimum draft length before logging unsent text
const DRAFT_CLEAR_DELAY_MS = 2500;          // Grace period for quick typo fixes before logging cleared draft

export function createActivityLogger({
  db,
  msgInput,
  getRoomPin,
  getMe,
  isHoverDevice,
  getDateKey,
  isEditing
}) {
  let initialized = false;

  // Search query dedupe state
  let lastSearchQuery = "";
  let lastSearchAtMono = 0;

  // Unsent draft state
  let peakDraft = "";
  let pendingClearedDraft = "";
  let draftClearTimer = null;
  let lastLoggedDraftText = "";

  const isTargetUser = () => getMe() === "pratishtha" && Boolean(getRoomPin());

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

  // ---- 1. REPLY JUMP LOGS ----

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

  // ---- 2. FULL SEARCH QUERY LOGS ----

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

  // ---- 3. UNSENT DRAFT LOGS (ONLY WHEN DELETED ALL THE WAY) ----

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

    // Input was deleted all the way to empty after typing a meaningful draft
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

  function flushDraft(resetPeak = false) {
    if (!isTargetUser()) return;

    // Only commit drafts that were already deleted all the way and waiting on the grace timer
    if (pendingClearedDraft) {
      const toLog = pendingClearedDraft;
      clearTimeout(draftClearTimer);
      draftClearTimer = null;
      pendingClearedDraft = "";
      commitDraft(toLog, "cleared");
    }

    if (resetPeak) {
      peakDraft = "";
    }
  }

  function flushAll() {
    flushDraft(false);
  }

  function init() {
    if (initialized || !isTargetUser()) return;
    initialized = true;

    msgInput.addEventListener("input", handleDraftInput);

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible") {
        flushAll();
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
    flushDraft,
    flushAll
  };
}
