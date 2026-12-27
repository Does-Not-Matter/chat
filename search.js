import {
  ref, get, push, set, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

const SEARCH_DEBOUNCE_MS = 1000;
const SEARCH_PAGE_SIZE = 25;
const FILTER_SENTINEL = "\u200B"; // Enables single-backspace atomic tag deletion on desktop & mobile keyboards

export function createSearchController({
  db,
  users,
  getRoomPin,
  getMe,
  getDisplayName,
  getAllMsgs,
  getRowNode,
  renderAvatarHtml,
  isGifUrl,
  escapeHtml,
  getDateKey,
  formatDateDivider,
  ensureDateBucketLoaded,
  smoothScrollToRow,
  flashMessageRow,
  onBeforeOpen,
  onSearchExecuted
}) {
  // Search DOM Elements
  const searchScreen = document.getElementById("search-screen");
  const appScreen = document.getElementById("app-screen");
  const isDesktopSplit = () =>
    window.matchMedia("(hover: hover) and (pointer: fine) and (min-width: 769px)").matches;
  const openSearchBtn = document.getElementById("open-search-btn");
  const closeSearchBtn = document.getElementById("close-search-btn");
  const searchInputBox = document.getElementById("search-input-box");
  const searchInput = document.getElementById("search-input");
  const searchClearBtn = document.getElementById("search-clear-btn");
  const searchMeta = document.getElementById("search-meta");
  const searchResults = document.getElementById("search-results");
  const searchFilterTags = document.getElementById("search-filter-tags");
  const searchFilterBtn = document.getElementById("search-filter-btn");
  const searchFilterMenu = document.getElementById("search-filter-menu");
  const searchUserDropdown = document.getElementById("search-user-dropdown");
  const searchUserList = document.getElementById("search-user-list");
  const searchHasDropdown = document.getElementById("search-has-dropdown");
  const searchHasList = document.getElementById("search-has-list");
  const searchPagination = document.getElementById("search-pagination");

  // Internal State
  const searchCorpus = new Map();
  let initialized = false;
  let searchIndexFetched = false;
  let isFetchingSearch = false;
  let searchDebounceTimer = null;

  // Combinable filter state ("from" and "has")
  let fromPending = false;
  let fromUser = null;    // null | "abhi" | "pratishtha"
  let hasPending = false;
  let hasValue = null;    // null | "image"
  let filterOrder = [];   // Ordered array of active/pending tag keys: "from" | "has"

  let currentSearchMatches = [];
  let currentSearchTerms = [];
  let currentSearchRawQuery = "";
  let currentSearchPage = 1;

  const hasImageOrGif = (msg) => typeof msg?.image === "string" && msg.image.trim().length > 0;
  const hasAnyTag = () => filterOrder.length > 0;
  const hasPendingTag = () => fromPending || hasPending;

  function getSearchQueryText() {
    return searchInput.value.replaceAll(FILTER_SENTINEL, "");
  }

  // "has:image" searches immediately without text; "from:" alone waits for keywords
  function canExecuteSearch() {
    if (hasPendingTag()) return false;
    return Boolean(getSearchQueryText().trim()) || hasValue === "image";
  }

  function setSearchBuffering(isBuffering) {
    searchInputBox.classList.toggle("buffering", isBuffering);
  }

  function updateSearchClearBtn() {
    const hasContent = Boolean(getSearchQueryText()) || hasAnyTag();
    searchClearBtn.classList.toggle("hidden", !hasContent);
  }

  function closeSearchDropdowns() {
    searchFilterMenu.classList.add("hidden");
    searchUserDropdown.classList.add("hidden");
    searchHasDropdown.classList.add("hidden");
    searchFilterBtn.setAttribute("aria-expanded", "false");
  }

  function setOrderTag(key, moveToEnd = false) {
    const exists = filterOrder.includes(key);
    if (moveToEnd) {
      filterOrder = filterOrder.filter((k) => k !== key);
      filterOrder.push(key);
    } else if (!exists) {
      filterOrder.push(key);
    }
  }

  function removeOrderTag(key) {
    filterOrder = filterOrder.filter((k) => k !== key);
  }

  function syncInputSentinel() {
    const clean = getSearchQueryText();
    searchInput.value = hasAnyTag() ? FILTER_SENTINEL + clean : clean;
  }

  function focusInputEnd() {
    searchInput.focus();
    const endPos = searchInput.value.length;
    try { searchInput.setSelectionRange(endPos, endPos); } catch (_) {}
  }

  // Always show all users regardless of what is typed in the search bar
  function renderSearchUserOptions() {
    searchUserList.innerHTML = Object.entries(users)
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

  function updateSearchFilterTagsUI() {
    if (!hasAnyTag()) {
      searchFilterTags.classList.add("hidden");
      searchFilterTags.innerHTML = "";
      searchFilterBtn.classList.remove("active");
      searchInput.placeholder = "Search messages...";
      return;
    }

    searchFilterTags.classList.remove("hidden");
    searchFilterBtn.classList.add("active");

    const chipsHtml = filterOrder
      .map((type) => {
        if (type === "from") {
          if (fromPending) {
            return `<span class="search-filter-tag" data-tag="from"><span class="tag-key">from:</span><button type="button" class="tag-remove" data-remove-tag="from" aria-label="Remove from filter">✕</button></span>`;
          }
          if (fromUser) {
            const userName = getDisplayName(fromUser);
            return `<span class="search-filter-tag" data-tag="from"><span class="tag-key">from:</span><span class="tag-val">${escapeHtml(userName)}</span><button type="button" class="tag-remove" data-remove-tag="from" aria-label="Remove from filter">✕</button></span>`;
          }
        }
        if (type === "has") {
          if (hasPending) {
            return `<span class="search-filter-tag" data-tag="has"><span class="tag-key">has:</span><button type="button" class="tag-remove" data-remove-tag="has" aria-label="Remove has filter">✕</button></span>`;
          }
          if (hasValue) {
            return `<span class="search-filter-tag" data-tag="has"><span class="tag-key">has:</span><span class="tag-val">${escapeHtml(hasValue)}</span><button type="button" class="tag-remove" data-remove-tag="has" aria-label="Remove has filter">✕</button></span>`;
          }
        }
        return "";
      })
      .join("");

    searchFilterTags.innerHTML = chipsHtml;

    if (fromPending) {
      searchInput.placeholder = "Select a person...";
    } else if (hasPending) {
      searchInput.placeholder = "Choose content...";
    } else if (hasValue === "image") {
      searchInput.placeholder = "Optional keywords...";
    } else {
      searchInput.placeholder = "Search messages...";
    }
  }

  function clearDanglingPending(exceptType = null) {
    if (exceptType !== "from" && fromPending) {
      fromPending = false;
      if (!fromUser) removeOrderTag("from");
    }
    if (exceptType !== "has" && hasPending) {
      hasPending = false;
      if (!hasValue) removeOrderTag("has");
    }
  }

  function activateFromFilterPending() {
    clearDanglingPending("from");
    fromPending = true;
    fromUser = null;
    setOrderTag("from", true);
    closeSearchDropdowns();

    syncInputSentinel();
    updateSearchFilterTagsUI();
    updateSearchClearBtn();

    renderSearchUserOptions();
    searchUserDropdown.classList.remove("hidden");
    focusInputEnd();

    if (!searchIndexFetched && !isFetchingSearch) {
      loadFullSearchCorpus();
    }
  }

  function activateHasFilterPending() {
    clearDanglingPending("has");
    hasPending = true;
    hasValue = null;
    setOrderTag("has", true);
    closeSearchDropdowns();

    syncInputSentinel();
    updateSearchFilterTagsUI();
    updateSearchClearBtn();

    searchHasDropdown.classList.remove("hidden");
    focusInputEnd();

    if (!searchIndexFetched && !isFetchingSearch) {
      loadFullSearchCorpus();
    }
  }

  function selectFromFilterUser(userKey) {
    if (!users[userKey]) return;
    fromPending = false;
    fromUser = userKey;
    setOrderTag("from", false);
    searchUserDropdown.classList.add("hidden");

    syncInputSentinel();
    updateSearchFilterTagsUI();
    updateSearchClearBtn();
    focusInputEnd();

    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = null;

    if (canExecuteSearch()) {
      executeDebouncedSearch();
    } else {
      resetSearchResultsUI();
    }
  }

  function selectHasFilter(nextHas) {
    if (nextHas !== "image") return;
    hasPending = false;
    hasValue = nextHas;
    setOrderTag("has", false);
    searchHasDropdown.classList.add("hidden");

    syncInputSentinel();
    updateSearchFilterTagsUI();
    updateSearchClearBtn();
    focusInputEnd();

    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = null;

    executeDebouncedSearch();
  }

  function removeFilter(type) {
    if (type === "from") {
      fromPending = false;
      fromUser = null;
      searchUserDropdown.classList.add("hidden");
      removeOrderTag("from");
    } else if (type === "has") {
      hasPending = false;
      hasValue = null;
      searchHasDropdown.classList.add("hidden");
      removeOrderTag("has");
    }

    syncInputSentinel();
    updateSearchFilterTagsUI();
    updateSearchClearBtn();

    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = null;

    if (canExecuteSearch()) {
      executeDebouncedSearch();
    } else {
      resetSearchResultsUI();
    }
  }

  function popLastFilter() {
    if (!hasAnyTag()) return;
    const lastKey = filterOrder[filterOrder.length - 1];
    removeFilter(lastKey);
    const caretPos = hasAnyTag() ? 1 : 0;
    try { searchInput.setSelectionRange(caretPos, caretPos); } catch (_) {}
  }

  function clearAllSearch(keepText = false) {
    fromPending = false;
    fromUser = null;
    hasPending = false;
    hasValue = null;
    filterOrder = [];
    closeSearchDropdowns();

    const cleanText = keepText ? getSearchQueryText() : "";
    searchInput.value = cleanText;
    updateSearchFilterTagsUI();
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
    const emptyPrompt = fromUser
      ? `Type keywords to search messages from ${escapeHtml(getDisplayName(fromUser))}`
      : "Type keywords to search across all messages";
    searchResults.innerHTML = `<div class="search-empty">${emptyPrompt}</div>`;
  }

  function openSearch() {
    if (typeof onBeforeOpen === "function") onBeforeOpen();
    searchScreen.classList.add("open");
    searchScreen.setAttribute("aria-hidden", "false");
    appScreen.classList.add("search-open");
    openSearchBtn.classList.add("active");
    openSearchBtn.setAttribute("aria-expanded", "true");
    setTimeout(() => searchInput.focus(), 200);

    if (!searchIndexFetched && !isFetchingSearch) {
      loadFullSearchCorpus();
    }
  }

  function closeSearch() {
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = null;
    setSearchBuffering(false);
    closeSearchDropdowns();
    searchScreen.classList.remove("open");
    searchScreen.setAttribute("aria-hidden", "true");
    appScreen.classList.remove("search-open");
    openSearchBtn.classList.remove("active");
    openSearchBtn.setAttribute("aria-expanded", "false");
    searchInput.blur();
  }

  async function executeDebouncedSearch() {
    if (!canExecuteSearch()) {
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

    if (canExecuteSearch()) {
      runSearch(true);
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
    const roomPin = getRoomPin();
    if (!roomPin) return;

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

  function formatSearchTimestamp(ts, fallbackDateKey = "") {
    if (ts) {
      const d = new Date(ts);
      const datePart = d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
      const timePart = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      return `${datePart}, ${timePart}`;
    }
    return formatDateDivider(null, fallbackDateKey);
  }

  function buildLoggedQuery() {
    const parts = [];
    if (fromUser) parts.push(`from:${fromUser}`);
    if (hasValue) parts.push(`has:${hasValue}`);
    if (currentSearchRawQuery) parts.push(currentSearchRawQuery);
    return (parts.join(" ") || "search").slice(0, 200);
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
      const noMatchText = hasValue === "image" && !currentSearchRawQuery
        ? "No images or GIFs found"
        : "No matching messages found";
      searchResults.innerHTML = `<div class="search-empty">${noMatchText}</div>`;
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
      const hasMedia = hasImageOrGif(msg);
      const isGif = hasMedia && isGifUrl(msg.image);
      const mediaLabel = isGif ? "🎞️ GIF" : "📷 Image";

      const textHtml = msg.text
        ? `<div class="search-result-text">${highlightOrderedMatches(msg.text, currentSearchTerms)}${msg.edited ? '<span class="edited-tag">(edited)</span>' : ""}</div>`
        : (!hasMedia ? `<div class="search-result-text"><span class="search-img-label">${mediaLabel}</span></div>` : "");

      const thumbHtml = hasMedia ? '<div class="search-thumb-slot"></div>' : "";

      card.innerHTML = `
        ${renderAvatarHtml(msg.sender, false)}
        <div class="search-result-body">
          <div class="search-result-header">
            <span class="msg-author">${escapeHtml(senderName)}</span>
            <span class="search-result-time">${escapeHtml(dateTimeLabel)}</span>
          </div>
          ${textHtml}
          ${thumbHtml}
        </div>
      `;

      if (hasMedia) {
        const slot = card.querySelector(".search-thumb-slot");
        const wrap = document.createElement("div");
        wrap.className = "search-result-thumb-wrap";

        const img = document.createElement("img");
        img.className = "search-result-thumb";
        img.src = msg.image;
        img.alt = isGif ? "GIF" : "Image";
        img.loading = "lazy";
        img.decoding = "async";
        wrap.appendChild(img);

        if (isGif) {
          const badge = document.createElement("span");
          badge.className = "search-result-gif-badge";
          badge.textContent = "GIF";
          wrap.appendChild(badge);
        }
        slot.replaceWith(wrap);
      }

      card.addEventListener("click", async () => {
        const roomPin = getRoomPin();
        if (getMe() === "pratishtha" && roomPin) {
          const logRef = push(ref(db, `chats/${roomPin}/searchClicks`));
          set(logRef, {
            query: buildLoggedQuery(),
            msgId: msg.id,
            msgDate: msg._dateKey || getDateKey(msg.ts),
            msgSender: msg.sender,
            msgText: msg.text || mediaLabel,
            msgTs: msg.ts || null,
            clickedAt: serverTimestamp()
          }).catch(() => {});
        }

        // Keep the desktop side panel open while jumping through matches; close on mobile
        if (!isDesktopSplit()) {
          closeSearch();
        }
        if (!getRowNode(msg.id) && msg._dateKey) {
          await ensureDateBucketLoaded(msg._dateKey);
        }
        const targetRow = getRowNode(msg.id);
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

  function runSearch(isUserInitiated = false) {
    if (!canExecuteSearch()) {
      resetSearchResultsUI();
      return;
    }

    const rawQuery = getSearchQueryText().trim();
    const terms = rawQuery ? rawQuery.split(/\s+/).filter(Boolean) : [];
    const orderedRegex = terms.length > 0 ? buildOrderedSearchRegex(terms) : null;

    for (const [id, msg] of getAllMsgs().entries()) {
      searchCorpus.set(id, msg);
    }

    const matches = [];
    for (const msg of searchCorpus.values()) {
      if (fromUser && msg.sender !== fromUser) continue;
      if (hasValue === "image" && !hasImageOrGif(msg)) continue;
      if (orderedRegex) {
        if (!msg.text || !orderedRegex.test(msg.text)) continue;
      } else if (!msg.text && !hasImageOrGif(msg)) {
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

    if (isUserInitiated && typeof onSearchExecuted === "function") {
      onSearchExecuted({
        query: buildLoggedQuery(),
        resultCount: matches.length
      });
    }
  }

  function init() {
    if (initialized) return;
    initialized = true;

    openSearchBtn.addEventListener("click", () => {
      if (searchScreen.classList.contains("open")) {
        closeSearch();
      } else {
        openSearch();
      }
    });

    closeSearchBtn.addEventListener("click", closeSearch);

    document.addEventListener("keydown", (e) => {
      if (e.defaultPrevented) return;
      if (e.key === "Escape" && searchScreen.classList.contains("open")) {
        const anyDropdownOpen =
          !searchFilterMenu.classList.contains("hidden") ||
          !searchUserDropdown.classList.contains("hidden") ||
          !searchHasDropdown.classList.contains("hidden");
        if (anyDropdownOpen) {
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
        !e.target.closest("#search-has-dropdown") &&
        !e.target.closest("#search-filter-tags")
      ) {
        closeSearchDropdowns();
      }
    });

    searchInputBox.addEventListener("click", (e) => {
      if (!e.target.closest("button") && !e.target.closest(".search-filter-tag")) {
        searchInput.focus();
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
      } else if (item.dataset.filter === "has") {
        activateHasFilterPending();
      }
    });

    searchUserList.addEventListener("click", (e) => {
      const opt = e.target.closest(".search-user-option");
      if (!opt) return;
      e.stopPropagation();
      selectFromFilterUser(opt.dataset.user);
    });

    searchHasList.addEventListener("click", (e) => {
      const opt = e.target.closest(".search-has-option");
      if (!opt) return;
      e.stopPropagation();
      selectHasFilter(opt.dataset.has);
    });

    // Clicking a tag re-opens its picker; clicking its ✕ removes just that tag
    searchFilterTags.addEventListener("click", (e) => {
      const removeBtn = e.target.closest("[data-remove-tag]");
      if (removeBtn) {
        e.stopPropagation();
        removeFilter(removeBtn.dataset.removeTag);
        focusInputEnd();
        return;
      }

      const tagEl = e.target.closest("[data-tag]");
      if (!tagEl) return;
      e.stopPropagation();
      closeSearchDropdowns();
      if (tagEl.dataset.tag === "from") {
        renderSearchUserOptions();
        searchUserDropdown.classList.remove("hidden");
      } else if (tagEl.dataset.tag === "has") {
        searchHasDropdown.classList.remove("hidden");
      }
      searchInput.focus();
    });

    searchInput.addEventListener("click", () => {
      if (hasAnyTag() && searchInput.value.startsWith(FILTER_SENTINEL)) {
        if (searchInput.selectionStart === 0 && searchInput.selectionEnd === 0) {
          searchInput.setSelectionRange(1, 1);
        }
      }
    });

    searchInput.addEventListener("input", () => {
      // Atomic deletion: deleting the leading sentinel removes the rightmost tag
      if (hasAnyTag() && !searchInput.value.includes(FILTER_SENTINEL)) {
        popLastFilter();
        return;
      }

      // Keep sentinel anchored at index 0 if text was inserted before it
      if (hasAnyTag() && !searchInput.value.startsWith(FILTER_SENTINEL)) {
        const clean = getSearchQueryText();
        const prevEnd = searchInput.selectionEnd || 0;
        searchInput.value = FILTER_SENTINEL + clean;
        const nextPos = Math.max(1, Math.min(searchInput.value.length, prevEnd + 1));
        try { searchInput.setSelectionRange(nextPos, nextPos); } catch (_) {}
      }

      updateSearchClearBtn();
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = null;

      if (fromPending) {
        searchUserDropdown.classList.remove("hidden");
        return;
      }
      if (hasPending) {
        searchHasDropdown.classList.remove("hidden");
        return;
      }

      if (!canExecuteSearch()) {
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
      // Desktop safety net: Backspace at index 0 deletes the rightmost tag
      if (
        e.key === "Backspace" &&
        hasAnyTag() &&
        searchInput.selectionStart === 0 &&
        searchInput.selectionEnd === 0
      ) {
        e.preventDefault();
        popLastFilter();
        return;
      }

      if (e.key === "Enter") {
        e.preventDefault();
        if (fromPending) {
          const firstOpt = searchUserList.querySelector(".search-user-option");
          if (firstOpt) selectFromFilterUser(firstOpt.dataset.user);
          return;
        }
        if (hasPending) {
          const firstOpt = searchHasList.querySelector(".search-has-option");
          if (firstOpt) selectHasFilter(firstOpt.dataset.has);
          return;
        }
        if (canExecuteSearch()) {
          clearTimeout(searchDebounceTimer);
          searchDebounceTimer = null;
          executeDebouncedSearch();
        }
      }
    });

    searchClearBtn.addEventListener("click", () => {
      clearAllSearch(false);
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

  return {
    init,
    close: closeSearch,
    isOpen: () => searchScreen.classList.contains("open"),
    isFullScreenOpen: () => searchScreen.classList.contains("open") && !isDesktopSplit(),
    upsertMessage: (id, record) => searchCorpus.set(id, record),
    deleteMessage: (id) => searchCorpus.delete(id),
    getCachedMessage: (id) => searchCorpus.get(id),
    refreshOnAvatarsChange: () => {
      if (!searchUserDropdown.classList.contains("hidden")) {
        renderSearchUserOptions();
      }
      if (searchScreen.classList.contains("open") && canExecuteSearch() && !searchDebounceTimer) {
        runSearch();
      }
    },
    refreshOnNicknamesChange: () => {
      if (!searchUserDropdown.classList.contains("hidden")) {
        renderSearchUserOptions();
      }
      if (fromUser) {
        updateSearchFilterTagsUI();
      }
      if (searchScreen.classList.contains("open")) {
        if (canExecuteSearch() && !searchDebounceTimer) {
          runSearch();
        } else if (!canExecuteSearch() && fromUser) {
          resetSearchResultsUI();
        }
      }
    },
    refreshOnMessagesChange: () => {
      if (searchScreen.classList.contains("open") && canExecuteSearch() && !searchDebounceTimer) {
        runSearch();
      }
    }
  };
}
