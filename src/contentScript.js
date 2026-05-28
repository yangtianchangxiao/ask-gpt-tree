(function () {
  const APP_ID = "asktree-root";
  const FLOAT_ID = "asktree-float";
  const STORAGE_PREFIX = "asktree:";
  const STORAGE_LIMITS = {
    selectedText: 500,
    surroundingText: 300,
    sourceMessageText: 500,
    question: 1000,
    promptSent: 300,
    answer: 700
  };
  const EMERGENCY_STORAGE_LIMITS = {
    selectedText: 220,
    surroundingText: 160,
    sourceMessageText: 220,
    question: 700,
    promptSent: 160,
    answer: 300
  };

  const state = {
    tree: null,
    selectedNodeId: null,
    activeSelection: null,
    collapsed: false,
    lastUrl: location.href,
    autoImportTimer: null,
    scrollSyncTimer: null,
    programmaticScrollUntil: 0,
    programmaticScrollNodeId: null,
    isImporting: false,
    observer: null
  };

  const selectors = {
    composer:
      'textarea, div[contenteditable="true"], [data-testid="composer-rich-textarea"]',
    sendButton:
      'button[data-testid="send-button"], button[aria-label*="Send"], button[aria-label*="发送"], button[type="submit"]'
  };

  init();

  function init() {
    if (document.getElementById(APP_ID)) return;
    state.tree = loadTree();
    injectPanel();
    render();
    startAutoImportObserver();
    scheduleAutoImport();
    window.addEventListener("scroll", scheduleScrollSync, { passive: true });
    document.addEventListener("scroll", scheduleScrollSync, { passive: true, capture: true });
    window.addEventListener("wheel", unlockProgrammaticScroll, { passive: true, capture: true });
    window.addEventListener("touchstart", unlockProgrammaticScroll, { passive: true, capture: true });
    window.addEventListener("keydown", handleViewportKeydown, { capture: true });
    document.addEventListener("pointerdown", handlePointerUnlock, { capture: true });
    setInterval(handleRouteChange, 1000);
  }

  function conversationKey() {
    const path = location.pathname || "root";
    return STORAGE_PREFIX + location.host + path;
  }

  function loadTree() {
    try {
      const raw = localStorage.getItem(conversationKey());
      if (raw) return compactTreeForStorage(JSON.parse(raw), STORAGE_LIMITS);
    } catch (_) {
      // Ignore malformed local state and start fresh.
    }
    return {
      id: crypto.randomUUID(),
      url: location.href,
      title: document.title || "ChatGPT",
      rootNodeIds: [],
      nodes: {},
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
  }

  function saveTree() {
    state.tree.updatedAt = Date.now();
    const key = conversationKey();
    try {
      localStorage.setItem(key, JSON.stringify(compactTreeForStorage(state.tree, STORAGE_LIMITS)));
      return true;
    } catch (error) {
      if (!isQuotaExceeded(error)) {
        console.warn("AskTree could not save tree.", error);
        return false;
      }
    }

    try {
      pruneOtherAskTreeStorage(key);
      localStorage.setItem(key, JSON.stringify(compactTreeForStorage(state.tree, EMERGENCY_STORAGE_LIMITS)));
      return true;
    } catch (error) {
      console.warn("AskTree storage quota exceeded. Keeping the tree in memory only.", error);
      return false;
    }
  }

  function compactTreeForStorage(tree, limits) {
    const next = {
      ...tree,
      nodes: {}
    };
    Object.entries(tree.nodes || {}).forEach(([id, node]) => {
      next.nodes[id] = compactNodeForStorage(node, limits);
    });
    return next;
  }

  function compactNodeForStorage(node, limits) {
    const next = { ...node };
    Object.entries(limits).forEach(([field, maxLength]) => {
      if (typeof next[field] === "string") {
        next[field] = field === "answer" || field === "sourceMessageText" || field === "surroundingText"
          ? firstSentenceForStorage(next[field], maxLength)
          : truncateForStorage(next[field], maxLength);
      }
    });
    return next;
  }

  function firstSentenceForStorage(text, maxLength) {
    const value = normalize(text).replace(/\s+/g, " ");
    if (!value) return "";
    const match = value.match(/^(.{20,}?[.!?。！？])(?:\s|$)/);
    const sentence = match ? match[1] : value;
    return truncateForStorage(sentence, maxLength);
  }

  function truncateForStorage(text, maxLength) {
    if (!text || text.length <= maxLength) return text || "";
    return `${text.slice(0, Math.max(0, maxLength - 24))}\n\n[AskTree truncated]`;
  }

  function isQuotaExceeded(error) {
    return error && (
      error.name === "QuotaExceededError" ||
      error.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
      error.code === 22 ||
      error.code === 1014
    );
  }

  function pruneOtherAskTreeStorage(currentKey) {
    const keys = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key && key.startsWith(STORAGE_PREFIX) && key !== currentKey) keys.push(key);
    }
    keys.forEach((key) => localStorage.removeItem(key));
  }

  function handleRouteChange() {
    if (location.href === state.lastUrl) return;
    state.lastUrl = location.href;
    state.tree = loadTree();
    state.selectedNodeId = null;
    hideFloatingAsk();
    render();
    scheduleAutoImport();
  }

  function injectPanel() {
    const root = document.createElement("aside");
    root.id = APP_ID;
    root.innerHTML = `
      <div class="asktree-shell">
        <div class="asktree-header">
          <button class="asktree-icon" data-action="collapse" title="Collapse">‹</button>
          <div>
            <div class="asktree-title">AskTree</div>
            <div class="asktree-subtitle">auto outline for ChatGPT asks</div>
          </div>
          <button class="asktree-icon" data-action="export" title="Download Markdown">⬇</button>
        </div>
        <div class="asktree-toolbar">
          <input class="asktree-search" placeholder="Search questions" />
          <button class="asktree-small" data-action="import" title="Clear and rebuild this tree from loaded ChatGPT messages">Rebuild</button>
          <button class="asktree-small" data-action="preview">Preview</button>
          <button class="asktree-small" data-action="copy-md">Copy MD</button>
        </div>
        <div class="asktree-body">
          <div class="asktree-empty">Use ChatGPT's selected-text Ask. AskTree will sync automatically.</div>
          <div class="asktree-list"></div>
        </div>
        <div class="asktree-detail"></div>
      </div>
    `;
    document.documentElement.appendChild(root);
    root.addEventListener("click", handlePanelClick);
    root.querySelector(".asktree-search").addEventListener("input", render);
  }

  function injectFloatingAsk() {
    const box = document.createElement("div");
    box.id = FLOAT_ID;
    box.innerHTML = `
      <button class="asktree-float-button">Ask</button>
      <div class="asktree-popover" hidden>
        <div class="asktree-popover-label">Ask about selection</div>
        <textarea class="asktree-question" placeholder="What is unclear here?"></textarea>
        <div class="asktree-popover-actions">
          <button data-float="cancel">Cancel</button>
          <button data-float="create">Create & Send</button>
        </div>
      </div>
    `;
    document.documentElement.appendChild(box);
    box.addEventListener("click", handleFloatClick);
  }

  function handleSelection() {
    const selection = window.getSelection();
    const text = selection ? selection.toString().trim() : "";
    if (!text || text.length < 2 || isInsideAskTree(selection.anchorNode)) {
      hideFloatingAsk();
      return;
    }

    const range = selection.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    state.activeSelection = {
      text,
      context: getSurroundingText(selection.anchorNode),
      sourceText: nearestMessageText(selection.anchorNode)
    };

    const float = document.getElementById(FLOAT_ID);
    float.style.left = `${Math.min(window.innerWidth - 310, rect.left + window.scrollX)}px`;
    float.style.top = `${rect.bottom + window.scrollY + 8}px`;
    float.classList.add("is-visible");
    float.querySelector(".asktree-popover").hidden = true;
  }

  function isInsideAskTree(node) {
    const element = node && (node.nodeType === Node.TEXT_NODE ? node.parentElement : node);
    return Boolean(element && element.closest && element.closest(`#${APP_ID}, #${FLOAT_ID}`));
  }

  function getSurroundingText(node) {
    const container = closestReadableBlock(node);
    const text = normalize(container ? container.innerText : document.body.innerText);
    return text.slice(0, 900);
  }

  function closestReadableBlock(node) {
    const element = node && (node.nodeType === Node.TEXT_NODE ? node.parentElement : node);
    return element && element.closest('article, [data-message-author-role], .markdown, p, li, pre, div');
  }

  function nearestMessageText(node) {
    const element = node && (node.nodeType === Node.TEXT_NODE ? node.parentElement : node);
    const message = element && element.closest('article, [data-message-author-role="assistant"], [data-testid*="conversation-turn"]');
    return normalize(message ? message.innerText : "");
  }

  function handleFloatClick(event) {
    const action = event.target.getAttribute("data-float");
    const button = event.target.closest(".asktree-float-button");
    if (button) {
      document.querySelector(`#${FLOAT_ID} .asktree-popover`).hidden = false;
      document.querySelector(`#${FLOAT_ID} .asktree-question`).focus();
      return;
    }
    if (action === "cancel") hideFloatingAsk();
    if (action === "create") {
      const question = document.querySelector(`#${FLOAT_ID} .asktree-question`).value.trim();
      createNodeFromSelection(question, null, true);
    }
  }

  function hideFloatingAsk() {
    const float = document.getElementById(FLOAT_ID);
    if (!float) return;
    float.classList.remove("is-visible");
    const popover = float.querySelector(".asktree-popover");
    const question = float.querySelector(".asktree-question");
    if (popover) popover.hidden = true;
    if (question) question.value = "";
  }

  function createNodeFromSelection(question, parentId, shouldSend) {
    const selected = state.activeSelection || { text: "", context: "", sourceText: "" };
    const node = createNode({
      parentId,
      selectedText: selected.text,
      surroundingText: selected.context,
      sourceMessageText: selected.sourceText,
      question: question || "Untitled question"
    });
    insertNode(node);
    state.selectedNodeId = node.id;
    saveTree();
    render();
    hideFloatingAsk();
    if (shouldSend) sendPromptForNode(node);
  }

  function createNode({ parentId, selectedText, surroundingText, sourceMessageText, question }) {
    const title = makeNodeTitle(question);
    return {
      id: crypto.randomUUID(),
      parentId,
      childrenIds: [],
      selectedText: truncateForStorage(selectedText, STORAGE_LIMITS.selectedText),
      surroundingText: firstSentenceForStorage(surroundingText, STORAGE_LIMITS.surroundingText),
      sourceMessageText: firstSentenceForStorage(sourceMessageText, STORAGE_LIMITS.sourceMessageText),
      question: truncateForStorage(question, STORAGE_LIMITS.question),
      promptSent: "",
      answer: "",
      answerStatus: "draft",
      title,
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
  }

  function makeNodeTitle(question) {
    return question.length > 80 ? question.slice(0, 77) + "..." : question;
  }

  function insertNode(node) {
    state.tree.nodes[node.id] = node;
    if (node.parentId && state.tree.nodes[node.parentId]) {
      state.tree.nodes[node.parentId].childrenIds.push(node.id);
    } else {
      node.parentId = null;
      state.tree.rootNodeIds.push(node.id);
    }
  }

  function sendPromptForNode(node) {
    const prompt = buildPrompt(node);
    node.promptSent = truncateForStorage(prompt, STORAGE_LIMITS.promptSent);
    node.answerStatus = "waiting";
    node.updatedAt = Date.now();
    saveTree();
    render();

    const ok = fillComposer(prompt);
    if (!ok) {
      navigator.clipboard && navigator.clipboard.writeText(prompt).catch(() => {});
      node.answerStatus = "manual";
      saveTree();
      render();
      alert("AskTree could not find the ChatGPT input box. The prompt was copied if clipboard permission is available.");
      return;
    }

    setTimeout(() => {
      const sent = clickSendButton();
      if (!sent) {
        alert("AskTree filled the prompt. Press Enter or click Send in ChatGPT.");
      }
    }, 250);
  }

  function buildPrompt(node) {
    const parent = node.parentId ? state.tree.nodes[node.parentId] : null;
    if (parent) {
      return [
        "I am studying through a question tree.",
        "",
        "Parent question:",
        parent.question,
        "",
        "Parent answer:",
        parent.answer || "(not bound yet)",
        "",
        "My follow-up question:",
        node.question,
        "",
        "Please answer this follow-up directly and explain how it connects to the parent question."
      ].join("\n");
    }

    return [
      "I am studying the following selected part of a ChatGPT answer:",
      "",
      `\"\"\"\n${node.selectedText}\n\"\"\"`,
      "",
      node.surroundingText
        ? `Nearby context:\n\"\"\"\n${node.surroundingText}\n\"\"\"\n`
        : "",
      "My question:",
      node.question,
      "",
      "Please focus on the selected part, explain it clearly, and avoid rewriting the entire original answer."
    ].filter(Boolean).join("\n");
  }

  function fillComposer(text) {
    const composer = findComposer();
    if (!composer) return false;
    composer.focus();

    if (composer.tagName === "TEXTAREA") {
      composer.value = text;
      composer.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    }

    composer.textContent = "";
    document.execCommand("insertText", false, text);
    composer.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
    return true;
  }

  function findComposer() {
    const candidates = [...document.querySelectorAll(selectors.composer)];
    return candidates.reverse().find((el) => isVisible(el) && !el.closest(`#${APP_ID}`));
  }

  function clickSendButton() {
    const buttons = [...document.querySelectorAll(selectors.sendButton)];
    const button = buttons.reverse().find((el) => isVisible(el) && !el.disabled);
    if (!button) return false;
    button.click();
    return true;
  }

  function getLatestAssistantText() {
    const candidates = [
      ...document.querySelectorAll('[data-message-author-role="assistant"], article')
    ].filter((el) => isVisible(el) && !el.closest(`#${APP_ID}`));
    const last = candidates.at(-1);
    return normalize(last ? last.innerText : "");
  }

  function handlePanelClick(event) {
    const action = event.target.getAttribute("data-action");
    const nodeEl = event.target.closest("[data-node-id]");
    if (nodeEl && !action) {
      state.selectedNodeId = nodeEl.dataset.nodeId;
      render();
      scrollToNodeMessage(nodeEl.dataset.nodeId);
      return;
    }

    if (action === "collapse") {
      state.collapsed = !state.collapsed;
      document.getElementById(APP_ID).classList.toggle("is-collapsed", state.collapsed);
    }
    if (action === "export") exportMarkdown();
    if (action === "copy-md") copyMarkdown();
    if (action === "preview") previewLearningMap();
    if (action === "import") forceRebuildExistingChat();
    if (action === "locate") scrollToNodeMessage(state.selectedNodeId);
    if (action === "delete") deleteSelectedNode();
  }

  function sendActiveDraft() {
    const node = selectedNode();
    if (!node) return;
    const q = document.querySelector(".asktree-detail-question");
    if (q) {
      node.question = q.value.trim() || node.question;
      node.title = makeNodeTitle(node.question);
    }
    sendPromptForNode(node);
  }

  function bindLatestAnswer() {
    const node = selectedNode();
    if (!node) return;
    const answer = getLatestAssistantText();
    if (!answer) {
      alert("Could not find a latest ChatGPT answer to bind.");
      return;
    }
    node.answer = firstSentenceForStorage(answer, STORAGE_LIMITS.answer);
    node.answerStatus = "answered";
    node.updatedAt = Date.now();
    saveTree();
    render();
  }

  function startAutoImportObserver() {
    if (state.observer) state.observer.disconnect();
    state.observer = new MutationObserver((mutations) => {
      const changedOutsidePanel = mutations.some((mutation) => {
        const target = mutation.target.nodeType === Node.ELEMENT_NODE ? mutation.target : mutation.target.parentElement;
        return target && !target.closest(`#${APP_ID}, #${FLOAT_ID}`);
      });
      if (changedOutsidePanel) scheduleAutoImport();
    });
    state.observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  }

  function scheduleAutoImport() {
    window.clearTimeout(state.autoImportTimer);
    state.autoImportTimer = window.setTimeout(() => importExistingChat({ silent: true, conservative: true }), 900);
  }

  function importExistingChat(options = {}) {
    if (state.isImporting) return 0;
    state.isImporting = true;
    const silent = options.silent !== false;
    const conservative = options.conservative === true;
    const messages = getChatMessages();
    const hadNodesBeforeImport = Boolean(state.tree.rootNodeIds && state.tree.rootNodeIds.length);
    let imported = 0;
    let updated = 0;
    let previousAssistant = "";

    for (let index = 0; index < messages.length; index += 1) {
      const message = messages[index];
      if (message.role === "assistant") {
        previousAssistant = message.text;
        continue;
      }
      if (message.role !== "user") continue;

      const nextAssistant = findNextAssistant(messages, index);
      const selectedText = extractSelectedTextFromUserMessage(message.element, message.text);
      const question = extractQuestionFromUserMessage(message.text, selectedText);
      const importKey = stableImportKey(question, selectedText, nextAssistant.message ? nextAssistant.message.text : "");

      if (!question) continue;

      const parentInfo = findQuestionParentForImportedAsk(selectedText, messages, message) || {};
      const existingNode = hadNodesBeforeImport
        ? findExistingImportedNode(importKey, message, { allowPositional: !conservative })
        : null;

      if (existingNode) {
        const changed = updateImportedNode(existingNode, {
          parentId: parentInfo.parentId || null,
          parentConfidence: parentInfo.confidence || "none",
          selectedText: truncateForStorage(selectedText, STORAGE_LIMITS.selectedText),
          surroundingText: firstSentenceForStorage(previousAssistant, STORAGE_LIMITS.surroundingText),
          sourceMessageText: firstSentenceForStorage(parentInfo.sourceMessageText || previousAssistant, STORAGE_LIMITS.sourceMessageText),
          sourceMessageIndex: parentInfo.sourceMessageIndex ?? null,
          sourceMessageOrdinal: parentInfo.sourceMessageOrdinal ?? null,
          sourceMessageKey: parentInfo.sourceMessageKey || "",
          sourceMessageContentKey: parentInfo.sourceMessageContentKey || "",
          question: truncateForStorage(question, STORAGE_LIMITS.question),
          answer: nextAssistant.message ? firstSentenceForStorage(nextAssistant.message.text, STORAGE_LIMITS.answer) : "",
          answerStatus: nextAssistant.message ? "answered" : "manual",
          importKey,
          userMessageIndex: message.index,
          userMessageOrdinal: message.roleOrdinal,
          userMessageKey: message.messageKey,
          userMessageContentKey: message.contentKey,
          answerMessageIndex: nextAssistant.index,
          answerMessageOrdinal: nextAssistant.message ? nextAssistant.message.roleOrdinal : null,
          answerMessageKey: nextAssistant.message ? nextAssistant.message.messageKey : "",
          answerMessageContentKey: nextAssistant.message ? nextAssistant.message.contentKey : ""
        }, { conservative });
        if (changed) updated += 1;
        continue;
      }

      if (conservative && hadNodesBeforeImport && !isNearDocumentEnd(message.element)) {
        continue;
      }

      const node = createNode({
        parentId: parentInfo.parentId || null,
        selectedText,
        surroundingText: previousAssistant,
        sourceMessageText: parentInfo.sourceMessageText || previousAssistant,
        question
      });
      node.sourceMessageIndex = parentInfo.sourceMessageIndex ?? null;
      node.sourceMessageOrdinal = parentInfo.sourceMessageOrdinal ?? null;
      node.sourceMessageKey = parentInfo.sourceMessageKey || "";
      node.sourceMessageContentKey = parentInfo.sourceMessageContentKey || "";
      node.answer = nextAssistant.message ? firstSentenceForStorage(nextAssistant.message.text, STORAGE_LIMITS.answer) : "";
      node.answerStatus = node.answer ? "answered" : "manual";
      node.importKey = importKey;
      node.userMessageIndex = message.index;
      node.userMessageOrdinal = message.roleOrdinal;
      node.userMessageKey = message.messageKey;
      node.userMessageContentKey = message.contentKey;
      node.answerMessageIndex = nextAssistant.index;
      node.answerMessageOrdinal = nextAssistant.message ? nextAssistant.message.roleOrdinal : null;
      node.answerMessageKey = nextAssistant.message ? nextAssistant.message.messageKey : "";
      node.answerMessageContentKey = nextAssistant.message ? nextAssistant.message.contentKey : "";
      insertNode(node);
      imported += 1;
    }

    state.isImporting = false;
    if (imported || updated) {
      saveTree();
      render();
      syncTreeNodeIntoView(state.selectedNodeId);
    }
    if (!silent) {
      if (imported || updated) {
        alert(`Imported ${imported} and updated ${updated} Ask node(s).`);
      } else {
        alert("No new existing Ask nodes found.");
      }
    }
    return imported + updated;
  }

  function forceRebuildExistingChat() {
    if (state.isImporting) return 0;
    state.isImporting = true;

    const previousTree = state.tree;
    const messages = getChatMessages();
    const rebuiltTree = {
      ...previousTree,
      title: document.title || previousTree.title || "ChatGPT",
      url: location.href,
      rootNodeIds: [],
      nodes: {},
      updatedAt: Date.now()
    };

    state.tree = rebuiltTree;
    let previousAssistant = "";
    let rebuilt = 0;

    for (let index = 0; index < messages.length; index += 1) {
      const message = messages[index];
      if (message.role === "assistant") {
        previousAssistant = message.text;
        continue;
      }
      if (message.role !== "user") continue;

      const nextAssistant = findNextAssistant(messages, index);
      const selectedText = extractSelectedTextFromUserMessage(message.element, message.text);
      const question = extractQuestionFromUserMessage(message.text, selectedText);
      if (!question) continue;

      const parentInfo = findQuestionParentForImportedAsk(selectedText, messages, message) || {};
      const node = createNode({
        parentId: parentInfo.parentId || null,
        selectedText,
        surroundingText: firstSentenceForStorage(previousAssistant, STORAGE_LIMITS.surroundingText),
        sourceMessageText: firstSentenceForStorage(parentInfo.sourceMessageText || previousAssistant, STORAGE_LIMITS.sourceMessageText),
        question
      });
      node.sourceMessageIndex = parentInfo.sourceMessageIndex ?? null;
      node.sourceMessageOrdinal = parentInfo.sourceMessageOrdinal ?? null;
      node.sourceMessageKey = parentInfo.sourceMessageKey || "";
      node.sourceMessageContentKey = parentInfo.sourceMessageContentKey || "";
      node.answer = nextAssistant.message ? firstSentenceForStorage(nextAssistant.message.text, STORAGE_LIMITS.answer) : "";
      node.answerStatus = node.answer ? "answered" : "manual";
      node.importKey = stableImportKey(question, selectedText, node.answer);
      node.userMessageIndex = message.index;
      node.userMessageOrdinal = message.roleOrdinal;
      node.userMessageKey = message.messageKey;
      node.userMessageContentKey = message.contentKey;
      node.answerMessageIndex = nextAssistant.index;
      node.answerMessageOrdinal = nextAssistant.message ? nextAssistant.message.roleOrdinal : null;
      node.answerMessageKey = nextAssistant.message ? nextAssistant.message.messageKey : "";
      node.answerMessageContentKey = nextAssistant.message ? nextAssistant.message.contentKey : "";
      insertNode(node);
      rebuilt += 1;
    }

    state.isImporting = false;
    if (!rebuilt) {
      state.tree = previousTree;
      alert("No loaded ChatGPT Ask messages found to rebuild from.");
      return 0;
    }

    state.selectedNodeId = rebuiltTree.rootNodeIds[0] || null;
    saveTree();
    render();
    syncTreeNodeIntoView(state.selectedNodeId);
    alert(`Rebuilt ${rebuilt} Ask node(s) from the currently loaded ChatGPT messages.`);
    return rebuilt;
  }

  function getChatMessages() {
    const roleElements = [
      ...document.querySelectorAll('[data-message-author-role="user"], [data-message-author-role="assistant"]')
    ].filter((el) => isVisible(el) && !el.closest(`#${APP_ID}, #${FLOAT_ID}`));

    if (roleElements.length) {
      return annotateChatMessages(roleElements.map((element) => ({
        role: element.getAttribute("data-message-author-role"),
        text: normalize(element.innerText),
        element
      })).filter((message) => message.text));
    }

    return annotateChatMessages([...document.querySelectorAll("article")]
      .filter((el) => isVisible(el) && !el.closest(`#${APP_ID}, #${FLOAT_ID}`))
      .map((element) => {
        const text = normalize(element.innerText);
        const lower = text.toLowerCase();
        const role = lower.startsWith("you said:") || lower.startsWith("you:") ? "user" : "assistant";
        return { role, text, element };
      })
      .filter((message) => message.text));
  }

  function annotateChatMessages(messages) {
    const roleCounts = {};
    return messages.map((message, index) => {
      const roleOrdinal = roleCounts[message.role] || 0;
      roleCounts[message.role] = roleOrdinal + 1;
      const elementKey = messageElementKey(message.element);
      const contentKey = messageContentKey(message.role, message.text);
      return {
        ...message,
        index,
        roleOrdinal,
        messageKey: elementKey || contentKey,
        elementKey,
        contentKey
      };
    });
  }

  function messageElementKey(element) {
    if (!element) return "";
    const candidates = [
      element.closest("[data-message-id]"),
      element.closest("[data-message-uuid]"),
      element.closest('[data-testid*="conversation-turn"]'),
      element.closest("article"),
      element
    ].filter(Boolean);

    for (const stableElement of candidates) {
      const messageId = stableElement.getAttribute && stableElement.getAttribute("data-message-id");
      if (messageId) return `data-message-id:${messageId}`;
      const messageUuid = stableElement.getAttribute && stableElement.getAttribute("data-message-uuid");
      if (messageUuid) return `data-message-uuid:${messageUuid}`;
      const testId = stableElement.getAttribute && stableElement.getAttribute("data-testid");
      if (isStableMessageTestId(testId)) return `data-testid:${testId}`;
      const id = stableElement.getAttribute && stableElement.getAttribute("id");
      if (isStableMessageDomId(id) && (stableElement === element || stableElement.tagName === "ARTICLE" || /message|turn|conversation/i.test(id))) {
        return `id:${id}`;
      }
    }
    return "";
  }

  function isStableMessageTestId(testId) {
    if (!testId || testId === "conversation-turn") return false;
    if (/^conversation-turn-\d+$/i.test(testId)) return false;
    return /message|uuid|thread|turn/i.test(testId);
  }

  function isStableMessageDomId(id) {
    if (!id) return false;
    if (/^(conversation-turn|message|turn)-?\d+$/i.test(id)) return false;
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return true;
    if (/^[a-z0-9_-]{16,}$/i.test(id) && /[a-z]/i.test(id) && /\d/.test(id)) return true;
    return false;
  }

  function messageContentKey(role, text) {
    return `content:${role}:${normalizeForSourceMatch(text).slice(0, 500)}`;
  }

  function findNextAssistant(messages, startIndex) {
    for (let index = startIndex + 1; index < messages.length; index += 1) {
      if (messages[index].role === "assistant") {
        return { message: messages[index], index };
      }
    }
    return { message: null, index: null };
  }

  function findQuestionParentForImportedAsk(selectedText, messages, userMessage) {
    const userMessageIndex = userMessage.index;
    const needle = normalize(selectedText);
    if (!needle || needle.length < 3) {
      return { parentId: null, confidence: "none", sourceMessageIndex: null, sourceMessageText: "" };
    }

    for (let index = userMessageIndex - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (message.role !== "assistant") continue;
      if (!textContainsSelection(message.text, needle)) continue;

      const parent = findParentNodeForSourceMessage(message, needle);

      return {
        parentId: parent ? parent.id : null,
        confidence: parent ? "source-parent" : "source",
        sourceMessageIndex: index,
        sourceMessageOrdinal: message.roleOrdinal,
        sourceMessageKey: message.messageKey,
        sourceMessageContentKey: message.contentKey,
        sourceMessageText: message.text
      };
    }

    return {
      parentId: null,
      confidence: "fallback",
      sourceMessageIndex: null,
      sourceMessageOrdinal: null,
      sourceMessageKey: "",
      sourceMessageContentKey: "",
      sourceMessageText: ""
    };
  }

  function findParentNodeForSourceMessage(message, selectedText) {
    const nodes = Object.values(state.tree.nodes)
      .filter((node) => node.answerStatus !== "source")
      .sort((a, b) => questionPositionValue(b) - questionPositionValue(a));

    const byBinding = findNodeByMessageBinding(nodes, message, "answerMessage");
    if (byBinding) return byBinding;

    if (normalize(selectedText).length < 16) return null;
    return uniqueMatch(nodes, (node) => textContainsSelection(node.answer || "", selectedText));
  }

  function questionPositionValue(value) {
    if (!value) return -1;
    if (value.userMessageOrdinal != null) return value.userMessageOrdinal;
    if (value.role === "user" && value.roleOrdinal != null) return value.roleOrdinal;
    if (value.userMessageIndex != null) return value.userMessageIndex;
    if (value.index != null) return value.index;
    return -1;
  }

  function extractSelectedTextFromUserMessage(element, text) {
    const chatgptAskSource = element.querySelector("button p.line-clamp-3");
    if (chatgptAskSource) {
      const value = normalize(chatgptAskSource.innerText || chatgptAskSource.textContent);
      if (value.length > 1) return value.slice(0, 1200);
    }

    const blockLike = [
      ...element.querySelectorAll("blockquote, q, pre")
    ].map((el) => normalize(el.innerText || el.textContent)).find((value) => value.length > 1);
    if (blockLike) return blockLike;

    const patterns = [
      /"""([\s\S]{8,}?)"""/,
      /「([\s\S]{4,}?)」/,
      /“([\s\S]{4,}?)”/,
      /"([^"\n]{8,})"/
    ];
    for (const pattern of patterns) {
      const match = text.match(pattern);
      if (match && match[1]) return normalize(match[1]).slice(0, 1200);
    }

    const quoteLines = text
      .split("\n")
      .filter((line) => line.trim().startsWith(">"))
      .map((line) => line.replace(/^\s*>\s?/, ""));
    if (quoteLines.length) return normalize(quoteLines.join("\n")).slice(0, 1200);

    return "";
  }

  function extractQuestionFromUserMessage(text, selectedText) {
    let question = normalize(text);
    if (selectedText) {
      question = normalize(question.replace(selectedText, ""));
    }
    question = question
      .replace(/"""[\s\S]*?"""/g, "")
      .replace(/「[\s\S]*?」/g, "")
      .replace(/“[\s\S]*?”/g, "")
      .replace(/^>\s?.*$/gm, "")
      .replace(/^(ask|ask chatgpt|selected text|selection|quote|引用|选中内容)[:：]?\s*/gim, "");
    return normalize(question).slice(0, 1000);
  }

  function textContainsSelection(text, selectedText) {
    const haystack = normalize(text);
    const needle = normalize(selectedText);
    if (haystack.includes(needle)) return true;
    const compactHaystack = haystack.replace(/\s+/g, " ");
    const compactNeedle = needle.replace(/\s+/g, " ");
    if (compactNeedle.length >= 8 && compactHaystack.includes(compactNeedle)) return true;
    return sameSourceText(compactHaystack, compactNeedle);
  }

  function normalizeForSourceMatch(text) {
    return normalize(text)
      .replace(/\\([_*[\]`])/g, "$1")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }

  function sameSourceText(a, b) {
    const left = normalizeForSourceMatch(a);
    const right = normalizeForSourceMatch(b);
    if (!left || !right) return false;
    if (left === right) return true;
    if (left.length >= 12 && right.includes(left)) return true;
    if (right.length >= 12 && left.includes(right)) return true;
    const min = Math.min(left.length, right.length);
    if (min < 24) return false;
    let samePrefix = 0;
    while (samePrefix < min && left[samePrefix] === right[samePrefix]) samePrefix += 1;
    return samePrefix / min > 0.82;
  }

  function scrollToNodeMessage(nodeId) {
    const node = state.tree.nodes[nodeId];
    if (!node) return;
    const messages = getChatMessages();
    const target = findMessageElementForNode(node, messages);
    if (!target) {
      alert("This AskTree node is no longer loaded in the current ChatGPT page. Use Rebuild to remove stale nodes.");
      return;
    }
    state.programmaticScrollNodeId = nodeId;
    state.programmaticScrollUntil = Date.now() + 4000;
    window.clearTimeout(state.scrollSyncTimer);
    target.scrollIntoView({ behavior: "auto", block: "center" });
    target.classList.add("asktree-target-highlight");
    window.setTimeout(() => target.classList.remove("asktree-target-highlight"), 1800);
  }

  function findMessageElementForNode(node, messages) {
    const userMessage = findMessageByNodeBinding(node, messages, "userMessage", "user");
    if (userMessage) return userMessage.element;

    if (hasUserMessageBinding(node)) return null;

    const sourceMessage = findMessageByNodeBinding(node, messages, "sourceMessage", "assistant");
    if (sourceMessage) return sourceMessage.element;

    const childMessage = findFirstChildMessage(node, messages);
    if (childMessage) return childMessage.element;

    const questionNeedle = normalize(node.question).slice(0, 160);
    if (questionNeedle) {
      const questionMessage = messages.find((message) =>
        message.role === "user" && textContainsSelection(message.text, questionNeedle)
      );
      if (questionMessage) return questionMessage.element;
    }

    const sourceNeedle = normalize(node.selectedText).slice(0, 160);
    if (sourceNeedle) {
      const sourceMessage = messages.find((message) => textContainsSelection(message.text, sourceNeedle));
      if (sourceMessage) return sourceMessage.element;
    }

    return null;
  }

  function hasUserMessageBinding(node) {
    return Boolean(node && (
      node.userMessageKey ||
      node.userMessageContentKey ||
      node.userMessageOrdinal != null ||
      node.userMessageIndex != null
    ));
  }

  function findFirstChildMessage(node, messages) {
    for (const childId of node.childrenIds || []) {
      const child = state.tree.nodes[childId];
      if (!child) continue;
      const direct = findMessageByNodeBinding(child, messages, "userMessage", "user");
      if (direct) return direct;
      const nested = findFirstChildMessage(child, messages);
      if (nested) return nested;
    }
    return null;
  }

  function scheduleScrollSync(event) {
    if (event && event.target && isInsideAskTree(event.target)) return;
    if (Date.now() < state.programmaticScrollUntil) return;
    window.clearTimeout(state.scrollSyncTimer);
    state.scrollSyncTimer = window.setTimeout(syncSelectedNodeFromViewport, 120);
  }

  function unlockProgrammaticScroll() {
    state.programmaticScrollUntil = 0;
    state.programmaticScrollNodeId = null;
  }

  function handlePointerUnlock(event) {
    if (isInsideAskTree(event.target)) return;
    unlockProgrammaticScroll();
  }

  function handleViewportKeydown(event) {
    const keys = ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "];
    if (keys.includes(event.key)) unlockProgrammaticScroll();
  }

  function isNearDocumentEnd(element) {
    if (!element) return false;
    const scroller = document.scrollingElement || document.documentElement;
    const rect = element.getBoundingClientRect();
    const elementBottom = rect.bottom + window.scrollY;
    const pageBottom = scroller.scrollHeight;
    return elementBottom >= pageBottom - window.innerHeight * 2.5;
  }

  function syncSelectedNodeFromViewport() {
    const messages = getChatMessages();
    if (!messages.length) return;
    const focusY = window.innerHeight * 0.42;
    let best = null;
    messages.forEach((message, index) => {
      const rect = message.element.getBoundingClientRect();
      if (rect.bottom < 0 || rect.top > window.innerHeight) return;
      const crossesFocus = rect.top <= focusY && rect.bottom >= focusY;
      const distance = crossesFocus ? 0 : Math.min(Math.abs(rect.top - focusY), Math.abs(rect.bottom - focusY));
      const visibleHeight = Math.min(rect.bottom, window.innerHeight) - Math.max(rect.top, 0);
      const score = distance * 1000 - visibleHeight;
      if (!best || score < best.score) best = { index, score };
    });
    if (!best) return;
    const node = findNodeForMessage(best.index, messages[best.index], messages);
    if (!node || node.id === state.selectedNodeId) return;
    state.selectedNodeId = node.id;
    render();
    syncTreeNodeIntoView(node.id);
  }

  function findNodeForMessage(messageIndex, message, messages) {
    if (message.role === "user") {
      return findNodeForUserMessage(message);
    }

    const answerNode = findNodeByMessageBinding(
      Object.values(state.tree.nodes).filter((node) => node.answerStatus !== "source"),
      message,
      "answerMessage"
    );
    if (answerNode) return answerNode;

    const previousUser = findPreviousUserMessage(messages, message.index);
    return previousUser ? findNodeForUserMessage(previousUser) : null;
  }

  function findPreviousUserMessage(messages, startIndex) {
    for (let index = startIndex - 1; index >= 0; index -= 1) {
      if (messages[index] && messages[index].role === "user") return messages[index];
    }
    return null;
  }

  function findNodeForUserMessage(message) {
    const nodes = Object.values(state.tree.nodes).filter((candidate) => candidate.answerStatus !== "source");
    if (message.elementKey) {
      const byElementKey = uniqueMatch(nodes, (node) => node.userMessageKey === message.elementKey);
      if (byElementKey) return byElementKey;
    }
    return uniqueMatch(nodes, (node) =>
      (node.userMessageContentKey && node.userMessageContentKey === message.contentKey) ||
      (!message.elementKey && node.userMessageKey && node.userMessageKey === message.contentKey)
    );
  }

  function syncTreeNodeIntoView(nodeId) {
    if (!nodeId) return;
    const root = document.getElementById(APP_ID);
    const el = root && root.querySelector(`[data-node-id="${CSS.escape(nodeId)}"]`);
    if (el) el.scrollIntoView({ block: "nearest" });
  }

  function stableImportKey(question, selectedText, answer) {
    return normalize(`${question}\n---\n${selectedText}\n---\n${answer.slice(0, 300)}`);
  }

  function findExistingImportedNode(importKey, userMessage, options = {}) {
    const nodes = Object.values(state.tree.nodes).filter((node) => node.answerStatus !== "source");
    const byMessageKey = userMessage.elementKey
      ? uniqueMatch(nodes, (node) => node.userMessageKey && node.userMessageKey === userMessage.elementKey)
      : null;
    if (byMessageKey) return byMessageKey;

    const byContentKey = uniqueMatch(nodes, (node) =>
      (node.userMessageContentKey && node.userMessageContentKey === userMessage.contentKey) ||
      (!userMessage.elementKey && node.userMessageKey && node.userMessageKey === userMessage.contentKey)
    );
    if (byContentKey) return byContentKey;

    const byImportKey = uniqueMatch(nodes, (node) => node.importKey === importKey);
    if (byImportKey) return byImportKey;

    return null;
  }

  function findMessageByNodeBinding(node, messages, prefix, role) {
    if (!node) return null;
    const candidates = role ? messages.filter((message) => message.role === role) : messages;
    const key = node[`${prefix}Key`];
    if (key && !isContentMessageKey(key)) {
      const match = uniqueMatch(candidates, (message) => message.elementKey && message.elementKey === key);
      if (match) return match;
    }

    const contentKey = node[`${prefix}ContentKey`];
    const fallbackContentKey = contentKey || (isContentMessageKey(key) ? key : "");
    if (fallbackContentKey) {
      const match = uniqueMatch(candidates, (message) => message.contentKey === fallbackContentKey);
      if (match) return match;
    }

    return null;
  }

  function findNodeByMessageBinding(nodes, message, prefix) {
    if (!message) return null;
    if (message.elementKey) {
      const byElementKey = uniqueMatch(nodes, (node) => node[`${prefix}Key`] === message.elementKey);
      if (byElementKey) return byElementKey;
    }

    return uniqueMatch(nodes, (node) =>
      (node[`${prefix}ContentKey`] && node[`${prefix}ContentKey`] === message.contentKey) ||
      (!message.elementKey && node[`${prefix}Key`] && node[`${prefix}Key`] === message.contentKey)
    );
  }

  function uniqueMatch(items, predicate) {
    let match = null;
    for (const item of items) {
      if (!predicate(item)) continue;
      if (match) return null;
      match = item;
    }
    return match;
  }

  function isContentMessageKey(key) {
    return typeof key === "string" && key.startsWith("content:");
  }

  function updateImportedNode(node, next, options = {}) {
    const conservative = options.conservative === true;
    let changed = false;
    const fields = conservative ? conservativeUpdateFields(node, next) : [
      "selectedText",
      "surroundingText",
      "sourceMessageText",
      "sourceMessageIndex",
      "sourceMessageOrdinal",
      "sourceMessageKey",
      "sourceMessageContentKey",
      "question",
      "answer",
      "answerStatus",
      "importKey",
      "userMessageIndex",
      "userMessageOrdinal",
      "userMessageKey",
      "userMessageContentKey",
      "answerMessageIndex",
      "answerMessageOrdinal",
      "answerMessageKey",
      "answerMessageContentKey"
    ];

    fields.forEach((field) => {
      if (node[field] === next[field]) return;
      node[field] = next[field];
      changed = true;
    });

    const title = makeNodeTitle(node.question || "");
    if (node.title !== title) {
      node.title = title;
      changed = true;
    }

    if (!conservative && setNodeParent(node, next.parentId || null)) changed = true;

    if (changed) node.updatedAt = Date.now();
    return changed;
  }

  function conservativeUpdateFields(node, next) {
    const fields = [];
    const sourceIsTrusted = next.parentConfidence === "source" || next.parentConfidence === "source-parent";
    const answerIsTrusted = trustedConservativeAnswerUpdate(node, next);

    if (next.userMessageKey) fields.push("userMessageKey");
    if (next.userMessageContentKey) fields.push("userMessageContentKey");
    if (next.question && (node.userMessageKey || node.userMessageContentKey === next.userMessageContentKey)) {
      fields.push("question");
    }
    if (next.selectedText) fields.push("selectedText");
    if (sourceIsTrusted && next.sourceMessageKey) fields.push("sourceMessageKey");
    if (sourceIsTrusted && next.sourceMessageContentKey) fields.push("sourceMessageContentKey");
    if (sourceIsTrusted && next.sourceMessageText) fields.push("sourceMessageText");
    if (answerIsTrusted) {
      fields.push("answer", "answerStatus", "importKey");
      if (next.answerMessageKey) fields.push("answerMessageKey");
      if (next.answerMessageContentKey) fields.push("answerMessageContentKey");
    }
    return fields;
  }

  function trustedConservativeAnswerUpdate(node, next) {
    if (!next.answer) return false;
    if (!node.answer) return true;
    if (node.answerMessageKey && next.answerMessageKey && node.answerMessageKey === next.answerMessageKey) return true;
    if (node.answerMessageContentKey && next.answerMessageContentKey && node.answerMessageContentKey === next.answerMessageContentKey) return true;
    return sameSourceText(node.answer, next.answer);
  }

  function setNodeParent(node, parentId) {
    let nextParentId = parentId;
    if (nextParentId === node.id || isDescendantNode(nextParentId, node.id)) {
      nextParentId = null;
    }
    if ((node.parentId || null) === (nextParentId || null)) return false;

    if (node.parentId && state.tree.nodes[node.parentId]) {
      state.tree.nodes[node.parentId].childrenIds = state.tree.nodes[node.parentId].childrenIds.filter((id) => id !== node.id);
    } else {
      state.tree.rootNodeIds = state.tree.rootNodeIds.filter((id) => id !== node.id);
    }

    node.parentId = nextParentId || null;
    if (node.parentId && state.tree.nodes[node.parentId]) {
      if (!state.tree.nodes[node.parentId].childrenIds.includes(node.id)) {
        state.tree.nodes[node.parentId].childrenIds.push(node.id);
      }
    } else {
      node.parentId = null;
      if (!state.tree.rootNodeIds.includes(node.id)) state.tree.rootNodeIds.push(node.id);
    }
    return true;
  }

  function isDescendantNode(candidateId, ancestorId) {
    let node = candidateId ? state.tree.nodes[candidateId] : null;
    while (node) {
      if (node.parentId === ancestorId) return true;
      node = node.parentId ? state.tree.nodes[node.parentId] : null;
    }
    return false;
  }

  function addChildFromDetail() {
    const node = selectedNode();
    if (!node) return;
    const input = document.querySelector(".asktree-followup-input");
    const question = input.value.trim();
    if (!question) return;
    const child = createNode({
      parentId: node.id,
      selectedText: node.answer || node.selectedText,
      surroundingText: "",
      sourceMessageText: "",
      question
    });
    insertNode(child);
    state.selectedNodeId = child.id;
    saveTree();
    render();
    sendPromptForNode(child);
  }

  function deleteSelectedNode() {
    const node = selectedNode();
    if (!node) return;
    if (!confirm("Delete this node and its children?")) return;
    removeNodeRecursive(node.id);
    state.selectedNodeId = null;
    saveTree();
    render();
  }

  function removeNodeRecursive(id) {
    const node = state.tree.nodes[id];
    if (!node) return;
    node.childrenIds.forEach(removeNodeRecursive);
    if (node.parentId && state.tree.nodes[node.parentId]) {
      state.tree.nodes[node.parentId].childrenIds = state.tree.nodes[node.parentId].childrenIds.filter((childId) => childId !== id);
    } else {
      state.tree.rootNodeIds = state.tree.rootNodeIds.filter((rootId) => rootId !== id);
    }
    delete state.tree.nodes[id];
  }

  function copySelectedPrompt() {
    const node = selectedNode();
    if (!node) return;
    navigator.clipboard && navigator.clipboard.writeText(buildPrompt(node));
  }

  function selectedNode() {
    return state.selectedNodeId ? state.tree.nodes[state.selectedNodeId] : null;
  }

  function render() {
    const root = document.getElementById(APP_ID);
    if (!root) return;
    const list = root.querySelector(".asktree-list");
    const empty = root.querySelector(".asktree-empty");
    const detail = root.querySelector(".asktree-detail");
    const query = (root.querySelector(".asktree-search")?.value || "").toLowerCase();
    const ids = state.tree.rootNodeIds.filter((id) => matchesTree(id, query));
    empty.hidden = ids.length > 0;
    list.innerHTML = ids.map((id) => renderNode(id, 0, query)).join("");
    detail.innerHTML = renderDetail();
  }

  function matchesTree(id, query) {
    if (!query) return true;
    const node = state.tree.nodes[id];
    if (!node) return false;
    const haystack = `${node.question} ${node.selectedText} ${node.answer}`.toLowerCase();
    return haystack.includes(query) || node.childrenIds.some((childId) => matchesTree(childId, query));
  }

  function renderNode(id, depth, query) {
    const node = state.tree.nodes[id];
    if (!node || !matchesTree(id, query)) return "";
    const active = node.id === state.selectedNodeId ? " is-active" : "";
    const status = node.answerStatus || "draft";
    const children = node.childrenIds.map((childId) => renderNode(childId, depth + 1, query)).join("");
    return `
      <div class="asktree-node${active}" data-node-id="${node.id}" style="--depth:${depth};--indent-depth:${Math.min(depth, 8)}">
        <div class="asktree-node-title">${escapeHtml(nodeDisplayTitle(node))}</div>
        <div class="asktree-node-meta">${escapeHtml(statusLabel(status))} · ${node.childrenIds.length} child</div>
      </div>
      ${children}
    `;
  }

  function nodeDisplayTitle(node) {
    if (node.answerStatus === "source") {
      return `源文：${compactTitle(node.selectedText || node.sourceMessageText || node.answer)}`;
    }
    const parent = node.parentId ? state.tree.nodes[node.parentId] : null;
    if (parent) {
      return `追问：${compactTitle(node.question)}`;
    }
    return `问题：${compactTitle(node.question)}`;
  }

  function nodeRelationText(node) {
    const parent = node.parentId ? state.tree.nodes[node.parentId] : null;
    if (!parent) return "Top-level question";
    const anchor = node.selectedText ? `\nAnchor: ${compactTitle(node.selectedText, 120)}` : "";
    return `Follow-up under: ${compactTitle(parent.question, 120)}${anchor}`;
  }

  function statusLabel(status) {
    if (status === "source") return "source";
    if (status === "answered") return "answered";
    if (status === "manual") return "pending";
    if (status === "waiting") return "waiting";
    return "draft";
  }

  function compactTitle(text, max = 52) {
    const value = normalize(text).replace(/\n/g, " ");
    return value.length > max ? value.slice(0, max - 3) + "..." : value;
  }

  function renderDetail() {
    const node = selectedNode();
    if (!node) {
      return `<div class="asktree-placeholder">Pick a node to inspect, continue, bind an answer, or export.</div>`;
    }
    return `
      <div class="asktree-detail-section">
        <div class="asktree-label">Relation</div>
        <div class="asktree-quote">${escapeHtml(nodeRelationText(node))}</div>
      </div>
      <div class="asktree-detail-section">
        <div class="asktree-label">Question</div>
        <div class="asktree-answer">${escapeHtml(node.question)}</div>
      </div>
      <div class="asktree-detail-section">
        <div class="asktree-label">Selected source</div>
        <div class="asktree-quote">${escapeHtml(node.selectedText || "(no selected source recorded)")}</div>
      </div>
      <div class="asktree-detail-section">
        <div class="asktree-label">Answer</div>
        <div class="asktree-answer">${escapeHtml(node.answer || "No answer recorded yet.")}</div>
      </div>
      <div class="asktree-actions asktree-actions-compact">
        <button data-action="locate">Locate</button>
        <button data-action="delete">Delete</button>
      </div>
    `;
  }

  function exportMarkdown() {
    const markdown = buildLearningMapMarkdown();
    const blob = new Blob([markdown], { type: "text/markdown" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${safeFilename(state.tree.title || "asktree")}.md`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function copyMarkdown() {
    const markdown = buildLearningMapMarkdown();
    navigator.clipboard && navigator.clipboard.writeText(markdown)
      .then(() => alert("Markdown copied."))
      .catch(() => alert("Could not copy Markdown. Use download instead."));
  }

  function previewLearningMap() {
    const html = buildLearningMapHtml();
    const blob = new Blob([html], { type: "text/html" });
    const url = URL.createObjectURL(blob);
    window.open(url, "_blank", "noopener,noreferrer");
    window.setTimeout(() => URL.revokeObjectURL(url), 30000);
  }

  function buildLearningMapHtml() {
    const questionNodes = Object.values(state.tree.nodes).filter((node) => node.answerStatus !== "source");
    const openQuestions = questionNodes.filter((node) =>
      !node.answer || node.answerStatus === "manual" || node.answerStatus === "draft" || node.answerStatus === "waiting"
    );
    const answeredCount = questionNodes.filter((node) => node.answer && node.answerStatus === "answered").length;
    const followupCount = questionNodes.filter((node) => node.parentId).length;
    const anchorCount = questionNodes.filter((node) => node.selectedText).length;
    const reviewNodes = questionNodes.filter((node) => node.answer);
    const previewData = {
      title: state.tree.title || "AskTree Learning Review",
      source: location.href,
      exported: new Date().toLocaleString(),
      rootIds: state.tree.rootNodeIds,
      stats: {
        questions: questionNodes.length,
        followups: followupCount,
        answered: answeredCount,
        anchors: anchorCount
      },
      nodes: questionNodes.map((node) => ({
        id: node.id,
        parentId: node.parentId,
        childrenIds: node.childrenIds,
        question: node.question,
        answer: node.answer,
        selectedText: node.selectedText,
        status: node.answerStatus,
        depth: previewNodeDepth(node.id)
      })),
      openQuestionIds: openQuestions.map((node) => node.id),
      reviewIds: reviewNodes.map((node) => node.id)
    };
    return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(previewData.title)}</title>
    <style>
      :root { color-scheme: light; }
      * { box-sizing: border-box; }
      body {
        margin: 0;
        color: #172026;
        background: #f3f5f4;
        font: 15px/1.6 Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }
      button { font: inherit; }
      main { max-width: 1440px; margin: 0 auto; padding: 28px 24px 56px; }
      header {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        gap: 18px;
        align-items: end;
        border-bottom: 1px solid rgba(23, 32, 38, 0.12);
        margin-bottom: 24px;
        padding-bottom: 22px;
      }
      h1 { margin: 0 0 8px; font-size: 34px; line-height: 1.15; letter-spacing: 0; }
      h2 { margin: 0 0 12px; font-size: 15px; letter-spacing: 0; }
      h3 { margin: 0; font-size: 20px; line-height: 1.35; letter-spacing: 0; }
      .meta { color: #667176; font-size: 13px; overflow-wrap: anywhere; }
      .stats { display: grid; grid-template-columns: repeat(4, minmax(82px, 1fr)); gap: 10px; min-width: 380px; }
      .stat {
        background: #fff;
        border: 1px solid rgba(23, 32, 38, 0.1);
        border-radius: 8px;
        padding: 10px 12px;
      }
      .stat strong { display: block; font-size: 22px; line-height: 1.1; }
      .stat span { color: #667176; font-size: 12px; }
      .workspace { display: grid; grid-template-columns: 330px minmax(360px, 1fr) 320px; gap: 18px; align-items: start; }
      .panel {
        border: 1px solid rgba(23, 32, 38, 0.12);
        border-radius: 8px;
        background: #fff;
        box-shadow: 0 10px 28px rgba(23, 32, 38, 0.06);
      }
      .graph,
      .review {
        position: sticky;
        top: 18px;
        max-height: calc(100vh - 36px);
        overflow: auto;
        padding: 16px;
      }
      .graph-tree { display: grid; gap: 8px; }
      .graph-node-wrap {
        position: relative;
        padding-left: var(--indent);
      }
      .graph-node-wrap.depth-child::before {
        content: "";
        position: absolute;
        left: var(--line-left);
        top: -8px;
        bottom: 50%;
        width: 2px;
        background: rgba(15, 118, 110, 0.24);
      }
      .graph-node-wrap.depth-child::after {
        content: "";
        position: absolute;
        left: var(--line-left);
        top: 50%;
        width: 22px;
        height: 2px;
        background: rgba(15, 118, 110, 0.24);
      }
      .graph-node {
        position: relative;
        z-index: 1;
        display: grid;
        width: 100%;
        gap: 4px;
        text-align: left;
        border: 1px solid rgba(23, 32, 38, 0.12);
        border-radius: 8px;
        background: #fff;
        color: #223036;
        padding: 10px 12px;
        cursor: pointer;
      }
      .graph-node:hover { border-color: rgba(15, 118, 110, 0.42); background: #f7fbfa; }
      .graph-node.is-active {
        border-color: #0f766e;
        background: #eef7f4;
        box-shadow: inset 0 0 0 1px rgba(15, 118, 110, 0.18);
      }
      .graph-title { font-size: 13px; font-weight: 700; line-height: 1.35; }
      .graph-meta { color: #667176; font-size: 11px; }
      .focus { min-height: calc(100vh - 150px); padding: 20px; }
      .focus-header {
        display: flex;
        justify-content: space-between;
        gap: 12px;
        align-items: start;
        margin-bottom: 16px;
      }
      .kicker {
        color: #0f766e;
        font-size: 12px;
        font-weight: 800;
        letter-spacing: 0.08em;
        text-transform: uppercase;
      }
      .badge {
        display: inline-flex;
        align-items: center;
        height: 24px;
        padding: 0 9px;
        border-radius: 8px;
        background: #eef7f4;
        color: #0f766e;
        font-size: 12px;
        font-weight: 700;
      }
      .relation {
        color: #667176;
        font-size: 13px;
        margin: 8px 0 0;
        overflow-wrap: anywhere;
      }
      .focus-grid {
        display: grid;
        grid-template-columns: 0.9fr 1.4fr;
        gap: 14px;
        margin-top: 18px;
      }
      .block {
        border: 1px solid rgba(23, 32, 38, 0.1);
        border-radius: 8px;
        padding: 14px;
        min-height: 104px;
      }
      .block-label {
        display: block;
        color: #667176;
        font-size: 11px;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.06em;
        margin-bottom: 4px;
      }
      .anchor { background: #eef7f4; }
      .answer { background: #faf9f5; }
      .text { white-space: pre-wrap; overflow-wrap: anywhere; }
      .children { margin-top: 18px; }
      .child-list { display: flex; flex-wrap: wrap; gap: 8px; }
      .chip {
        border: 1px solid rgba(23, 32, 38, 0.12);
        border-radius: 999px;
        background: #fff;
        color: #223036;
        padding: 7px 10px;
        cursor: pointer;
      }
      .chip:hover { border-color: #0f766e; background: #eef7f4; }
      .review-card {
        border: 1px solid rgba(23, 32, 38, 0.1);
        border-radius: 8px;
        background: #faf9f5;
        padding: 14px;
        margin-bottom: 12px;
      }
      .review-question { font-weight: 800; line-height: 1.4; margin-bottom: 10px; }
      .review-answer {
        display: none;
        border-top: 1px solid rgba(23, 32, 38, 0.1);
        margin-top: 10px;
        padding-top: 10px;
      }
      .review-answer.is-visible { display: block; }
      .review-actions { display: flex; gap: 8px; margin-bottom: 16px; }
      .review-actions button {
        border: 1px solid rgba(23, 32, 38, 0.12);
        border-radius: 8px;
        background: #fff;
        padding: 7px 10px;
        cursor: pointer;
      }
      .review-actions button:hover { border-color: #0f766e; background: #eef7f4; }
      .open-list { margin: 0; padding-left: 18px; }
      .open-list li { margin: 8px 0; }
      .muted { color: #667176; }
      .empty {
        padding: 32px;
        color: #667176;
        text-align: center;
      }
      @media (max-width: 1100px) {
        main { padding: 28px 16px 56px; }
        header { grid-template-columns: 1fr; }
        .stats { min-width: 0; grid-template-columns: repeat(2, minmax(0, 1fr)); }
        .workspace { grid-template-columns: 1fr; }
        .graph,
        .review { position: static; max-height: none; }
        .focus { min-height: auto; }
        .focus-grid { grid-template-columns: 1fr; }
      }
      @media print {
        body { background: #fff; }
        main { max-width: none; padding: 24px; }
        .graph,
        .review { position: static; max-height: none; }
        .panel { break-inside: avoid; }
      }
    </style>
  </head>
  <body>
    <main>
      <header>
        <div>
          <h1>${escapeHtml(previewData.title)}</h1>
          <div class="meta">Source: ${escapeHtml(previewData.source)}</div>
          <div class="meta">Exported: ${escapeHtml(previewData.exported)}</div>
        </div>
        <div class="stats">
          <div class="stat"><strong>${questionNodes.length}</strong><span>questions</span></div>
          <div class="stat"><strong>${followupCount}</strong><span>follow-ups</span></div>
          <div class="stat"><strong>${answeredCount}</strong><span>answered</span></div>
          <div class="stat"><strong>${anchorCount}</strong><span>anchors</span></div>
        </div>
      </header>
      <div class="workspace">
        <aside class="panel graph">
          <h2>Question Map</h2>
          <div class="graph-tree">${renderReviewGraph()}</div>
        </aside>
        <section class="panel focus">
          <div id="focus-card" class="empty">No questions recorded yet.</div>
        </section>
        <aside class="panel review">
          <h2>Review Mode</h2>
          <div id="review-card" class="review-card"></div>
          <div class="review-actions">
            <button id="toggle-answer" type="button">Show answer</button>
            <button id="next-card" type="button">Next</button>
          </div>
          <h2>Open Questions</h2>
          <ul id="open-list" class="open-list"></ul>
        </aside>
      </div>
    </main>
    <script>
      const DATA = ${safeJsonScript(previewData)};
      const nodesById = Object.fromEntries(DATA.nodes.map(function(node) { return [node.id, node]; }));
      let selectedId = DATA.rootIds[0] || (DATA.nodes[0] && DATA.nodes[0].id);
      let reviewIndex = 0;
      let answerVisible = false;

      function escapeText(value) {
        return String(value || "")
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")
          .replace(/"/g, "&quot;")
          .replace(/'/g, "&#039;");
      }

      function compact(value, maxLength) {
        const text = String(value || "").replace(/\\s+/g, " ").trim();
        return text.length > maxLength ? text.slice(0, maxLength - 3) + "..." : text;
      }

      function selectNode(id) {
        if (!nodesById[id]) return;
        selectedId = id;
        document.querySelectorAll(".graph-node").forEach(function(button) {
          button.classList.toggle("is-active", button.dataset.nodeId === id);
        });
        renderFocus();
      }

      function renderFocus() {
        const node = nodesById[selectedId];
        const target = document.getElementById("focus-card");
        if (!node) {
          target.className = "empty";
          target.textContent = "No questions recorded yet.";
          return;
        }
        const parent = node.parentId ? nodesById[node.parentId] : null;
        const children = (node.childrenIds || []).map(function(id) { return nodesById[id]; }).filter(Boolean);
        const anchor = node.selectedText || (parent ? "No selected anchor recorded." : "Started from the conversation topic.");
        const answer = node.answer || "No answer recorded yet.";
        target.className = "";
        target.innerHTML =
          '<div class="focus-header">' +
            '<div>' +
              '<div class="kicker">' + (parent ? "Follow-up" : "Root question") + '</div>' +
              '<h3>' + escapeText(node.question) + '</h3>' +
              (parent ? '<div class="relation">Under: ' + escapeText(parent.question) + '</div>' : '') +
            '</div>' +
            '<span class="badge">' + children.length + ' child</span>' +
          '</div>' +
          '<div class="focus-grid">' +
            '<div class="block anchor"><span class="block-label">Anchor</span><div class="text">' + escapeText(anchor) + '</div></div>' +
            '<div class="block answer"><span class="block-label">Answer</span><div class="text">' + escapeText(answer) + '</div></div>' +
          '</div>' +
          '<div class="children">' +
            '<h2>Next branches</h2>' +
            (children.length ? '<div class="child-list">' + children.map(function(child) {
              return '<button class="chip" type="button" data-jump-id="' + escapeText(child.id) + '">' + escapeText(compact(child.question, 54)) + '</button>';
            }).join("") + '</div>' : '<div class="muted">No follow-up branches yet.</div>') +
          '</div>';
        target.querySelectorAll("[data-jump-id]").forEach(function(button) {
          button.addEventListener("click", function() { selectNode(button.dataset.jumpId); });
        });
      }

      function renderReview() {
        const card = document.getElementById("review-card");
        const ids = DATA.reviewIds.length ? DATA.reviewIds : DATA.nodes.map(function(node) { return node.id; });
        const node = nodesById[ids[reviewIndex % Math.max(ids.length, 1)]];
        if (!node) {
          card.innerHTML = '<div class="muted">No review cards yet.</div>';
          return;
        }
        card.innerHTML =
          '<div class="review-question">' + escapeText(node.question) + '</div>' +
          '<div class="muted">Try answering before revealing GPT\\'s answer.</div>' +
          '<div class="review-answer' + (answerVisible ? ' is-visible' : '') + '">' + escapeText(node.answer || "No answer recorded yet.") + '</div>';
      }

      function renderOpenQuestions() {
        const list = document.getElementById("open-list");
        const openNodes = DATA.openQuestionIds.map(function(id) { return nodesById[id]; }).filter(Boolean);
        list.innerHTML = openNodes.length
          ? openNodes.map(function(node) { return '<li>' + escapeText(compact(node.question, 86)) + '</li>'; }).join("")
          : '<li class="muted">No open questions detected.</li>';
      }

      document.querySelectorAll(".graph-node").forEach(function(button) {
        button.addEventListener("click", function() { selectNode(button.dataset.nodeId); });
      });
      document.getElementById("toggle-answer").addEventListener("click", function(event) {
        answerVisible = !answerVisible;
        event.target.textContent = answerVisible ? "Hide answer" : "Show answer";
        renderReview();
      });
      document.getElementById("next-card").addEventListener("click", function() {
        reviewIndex += 1;
        answerVisible = false;
        document.getElementById("toggle-answer").textContent = "Show answer";
        renderReview();
      });

      selectNode(selectedId);
      renderReview();
      renderOpenQuestions();
    </script>
  </body>
</html>`;
  }

  function renderReviewGraph() {
    if (!state.tree.rootNodeIds.length) return `<div class="empty">No questions recorded yet.</div>`;
    return state.tree.rootNodeIds.map((id) => renderReviewGraphNode(id, 0)).join("");
  }

  function renderReviewGraphNode(id, depth) {
    const node = state.tree.nodes[id];
    if (!node) return "";
    const status = node.answer ? "answered" : "open";
    return `
      <div class="graph-node-wrap ${depth ? "depth-child" : ""}" style="--indent:${depth * 28}px; --line-left:${Math.max(0, (depth - 1) * 28 + 13)}px">
        <button class="graph-node" type="button" data-node-id="${escapeHtml(id)}">
          <span class="graph-title">${escapeHtml(compactText(node.question, depth ? 72 : 92))}</span>
          <span class="graph-meta">${status} · ${node.childrenIds.length} child</span>
        </button>
      </div>
      ${node.childrenIds.map((childId) => renderReviewGraphNode(childId, depth + 1)).join("")}
    `;
  }

  function previewNodeDepth(id) {
    let depth = 0;
    let node = state.tree.nodes[id];
    while (node && node.parentId && depth < 20) {
      depth += 1;
      node = state.tree.nodes[node.parentId];
    }
    return depth;
  }

  function buildLearningMapMarkdown() {
    const lines = [
      `# ${state.tree.title || "AskTree Learning Map"}`,
      "",
      `- Source: ${location.href}`,
      `- Exported: ${new Date().toISOString()}`,
      `- Questions: ${Object.values(state.tree.nodes).filter((node) => node.answerStatus !== "source").length}`,
      "",
      "## Map",
      ""
    ];

    state.tree.rootNodeIds.forEach((id) => appendMarkdownOutline(lines, id, 0));

    lines.push("", "## Notes", "");
    state.tree.rootNodeIds.forEach((id) => appendMarkdown(lines, id, 2));

    const openQuestions = Object.values(state.tree.nodes)
      .filter((node) => node.answerStatus !== "source")
      .filter((node) => !node.answer || node.answerStatus === "manual" || node.answerStatus === "draft" || node.answerStatus === "waiting");

    if (openQuestions.length) {
      lines.push("", "## Open Questions", "");
      openQuestions.forEach((node) => lines.push(`- ${node.question}`));
    }

    return lines.join("\n");
  }

  function appendMarkdownOutline(lines, id, depth) {
    const node = state.tree.nodes[id];
    if (!node) return;
    const indent = "  ".repeat(depth);
    lines.push(`${indent}- ${node.question}`);
    node.childrenIds.forEach((childId) => appendMarkdownOutline(lines, childId, depth + 1));
  }

  function appendMarkdown(lines, id, level) {
    const node = state.tree.nodes[id];
    if (!node) return;
    lines.push(`${"#".repeat(level)} ${node.question}`, "");
    const parent = node.parentId ? state.tree.nodes[node.parentId] : null;
    if (parent) lines.push(`Parent: ${parent.question}`, "");
    if (node.selectedText) lines.push("Anchor:", "", `> ${node.selectedText.replace(/\n/g, "\n> ")}`, "");
    if (node.answer) lines.push("Answer:", "", node.answer, "");
    node.childrenIds.forEach((childId) => appendMarkdown(lines, childId, Math.min(level + 1, 6)));
  }

  function safeFilename(text) {
    return normalize(text)
      .replace(/[\\/:*?"<>|]+/g, "-")
      .replace(/\s+/g, "-")
      .slice(0, 80) || "asktree";
  }

  function isVisible(el) {
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function normalize(text) {
    return (text || "").replace(/\s+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  function compactText(text, maxLength) {
    const value = normalize(text).replace(/\s+/g, " ");
    if (value.length <= maxLength) return value;
    return `${value.slice(0, Math.max(0, maxLength - 3))}...`;
  }

  function safeJsonScript(value) {
    return JSON.stringify(value)
      .replace(/</g, "\\u003c")
      .replace(/>/g, "\\u003e")
      .replace(/&/g, "\\u0026")
      .replace(/\u2028/g, "\\u2028")
      .replace(/\u2029/g, "\\u2029");
  }

  function escapeHtml(text) {
    return String(text || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }
})();
