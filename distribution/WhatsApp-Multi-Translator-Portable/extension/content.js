(() => {
  const DEFAULTS = {
    autoIncoming: true,
    autoOutgoing: true,
    translationProvider: "deepseek",
    incomingTarget: "zh",
    outgoingTarget: "auto",
  };
  const LANGUAGES = {
    zh: { name: "中文", apiCode: "ZH", local: "zh" },
    en: { name: "英语", apiCode: "EN" },
    es: { name: "西班牙语", apiCode: "ES", local: "es" },
    fr: { name: "法语", apiCode: "FR" },
    de: { name: "德语", apiCode: "DE" },
    "pt-BR": { name: "葡萄牙语（巴西）", apiCode: "PT-BR" },
    "pt-PT": { name: "葡萄牙语（葡萄牙）", apiCode: "PT-PT" },
    ar: { name: "阿拉伯语", apiCode: "AR" },
    it: { name: "意大利语", apiCode: "IT" },
    ko: { name: "韩语", apiCode: "KO" },
    ja: { name: "日语", apiCode: "JA" },
  };
  const TEXT_SELECTOR = '#main [data-testid="selectable-text"], #main .selectable-text';
  let translated = new WeakMap();
  let pending = new WeakMap();
  let settings = { ...DEFAULTS };
  let scanTimer;
  let previewNode;
  let setupNode;
  let startupTask;
  let localReady = false;
  let translationNoticeShown = false;
  let detectedLanguages = new WeakMap();
  const bridgeRequests = new Map();
  let requestSequence = 0;

  const hashText = (text) => {
    let hash = 2166136261;
    for (let i = 0; i < text.length; i += 1) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  };

  function canTranslateText(text) {
    return text.length >= 2 && text.length <= 2400 && /[\p{L}]/u.test(text);
  }

  function isMostlyChinese(text) {
    const letters = [...text.matchAll(/\p{L}/gu)].length;
    const han = [...text.matchAll(/\p{Script=Han}/gu)].length;
    return han > 0 && han / Math.max(letters, 1) >= 0.3;
  }

  function languageCode(language) {
    return LANGUAGES[language]?.apiCode || "";
  }

  function normalizeDetectedLanguage(language) {
    const raw = String(language || "").trim().toUpperCase().replaceAll("_", "-");
    const aliases = {
      CHINESE: "ZH", "SIMPLIFIED CHINESE": "ZH", ENGLISH: "EN", SPANISH: "ES", ESPAÑOL: "ES",
      FRENCH: "FR", FRANÇAIS: "FR", GERMAN: "DE", DEUTSCH: "DE", PORTUGUESE: "PT",
      ARABIC: "AR", ITALIAN: "IT", KOREAN: "KO", JAPANESE: "JA",
    };
    const code = aliases[raw] || raw.split("-")[0];
    if (code === "PT") return "pt-BR";
    const key = Object.entries(LANGUAGES).find(([, value]) => value.apiCode === code)?.[0];
    return key || "";
  }

  async function translate(text, targetLanguage, sourceLanguage = "auto", context = "") {
    const license = await chrome.runtime.sendMessage({ type: "wtx-license-check" });
    if (!license?.valid) throw new Error(license?.error || "请先激活此浏览器中的插件。");
    if (settings.translationProvider === "deepseek") {
      const response = await chrome.runtime.sendMessage({
        type: "wtx-native-translate",
        text,
        targetLanguage: languageCode(targetLanguage),
        sourceLanguage: sourceLanguage === "auto" ? "auto" : languageCode(sourceLanguage),
        context,
      });
      if (!response?.ok) throw new Error(response?.error || "DeepSeek 翻译 Agent 暂不可用。");
      return { text: response.text, sourceLanguage: response.sourceLanguage || "" };
    }
    if (!localReady) throw new Error("请先启动本机翻译。");
    if (!LANGUAGES[targetLanguage]?.local) throw new Error("本机模式暂支持西班牙语和中文；其他语言请切换到 DeepSeek Agent 模式。");
    return requestBridge("translate", { text, targetLanguage: LANGUAGES[targetLanguage].local });
  }

  function requestBridge(action, payload = {}, onProgress) {
    return new Promise((resolve, reject) => {
      const id = `${Date.now()}-${++requestSequence}`;
      const timer = setTimeout(() => {
        bridgeRequests.delete(id);
        reject(new Error(action === "prepare" ? "语言包下载超时，请检查网络后重试。" : "翻译超时，请重试。"));
      }, action === "prepare" ? 300000 : 60000);
      bridgeRequests.set(id, { resolve, reject, timer, onProgress });
      document.dispatchEvent(new CustomEvent("wtx:request", { detail: JSON.stringify({ id, action, ...payload }) }));
    });
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== location.origin) return;
    const response = event.data;
    if (!response?.__wtxTranslatorBridge || typeof response.id !== "string") return;
    if (response.type === "ready" && response.id === "__resume__") {
      localReady = true;
      setupNode?.remove();
      setupNode = null;
      scheduleScan();
      return;
    }
    const request = bridgeRequests.get(response.id);
    if (!request) return;
    if (response.type === "progress") {
      request.onProgress?.(response.message);
      return;
    }
    if (response.type !== "result") return;
    clearTimeout(request.timer);
    bridgeRequests.delete(response.id);
    if (!response.ok) request.reject(new Error(response.error || "本机翻译失败。"));
    else request.resolve(response);
  });

  function findMessageElement(textNode) {
    return textNode.closest("[data-testid='msg-container']") ||
      textNode.closest(".message-in, .message-out") ||
      textNode.closest("[data-id]");
  }

  function isQuotedTextNode(node) {
    return Boolean(node?.closest([
      '[data-testid="quoted-message"]',
      '[data-testid*="quoted"]',
      '[data-testid*="reply"]',
      "[data-quoted-message]",
      ".quoted-message",
      ".quotedMsg",
      "button",
      '[role="button"]',
      'button[aria-label*="quoted" i]',
      'button[aria-label*="reply" i]',
      'button[aria-label*="引用" i]',
      '[role="button"][aria-label*="quoted" i]',
      '[role="button"][aria-label*="reply" i]',
      '[role="button"][aria-label*="引用" i]',
    ].join(", ")));
  }

  function inferMessageDirectionFromPosition(message, sourceNode) {
    const conversation = document.querySelector("#main");
    if (!conversation || !message || !sourceNode) return "";
    const conversationRect = conversation.getBoundingClientRect();
    if (!conversationRect.width) return "";

    // Prefer the widest compact box around the text; the message row itself
    // often spans the full conversation width and does not reveal alignment.
    let box = null;
    for (let node = sourceNode; node && node !== conversation; node = node.parentElement) {
      const rect = node.getBoundingClientRect();
      if (rect.width > 0 && rect.width < conversationRect.width * 0.94) box = rect;
      if (node === message) break;
    }
    if (!box) return "";

    const leftGap = box.left - conversationRect.left;
    const rightGap = conversationRect.right - box.right;
    if (Math.abs(leftGap - rightGap) < conversationRect.width * 0.07) return "";
    return leftGap < rightGap ? "incoming" : "outgoing";
  }

  function messageDirection(message, sourceNode) {
    const directionNode = sourceNode?.closest(".message-in, .message-out");
    if (directionNode) return directionNode.classList.contains("message-in") ? "incoming" : "outgoing";
    if (message.matches(".message-in")) return "incoming";
    if (message.matches(".message-out")) return "outgoing";
    const incoming = message.querySelector(":scope .message-in");
    const outgoing = message.querySelector(":scope .message-out");
    if (incoming && !outgoing) return "incoming";
    if (outgoing && !incoming) return "outgoing";
    return inferMessageDirectionFromPosition(message, sourceNode);
  }

  function getMessageText(textNode) {
    if (isQuotedTextNode(textNode)) return "";
    const message = findMessageElement(textNode);
    if (!message) return "";
    const candidates = [...message.querySelectorAll('[data-testid="selectable-text"], .selectable-text')]
      .filter((node) => (
        !node.closest(".wtx-translation") &&
        !isQuotedTextNode(node)
      ));
    const candidateSet = new Set(candidates);
    const topLevelNodes = candidates.filter((node) => {
      for (let parent = node.parentElement; parent && parent !== message; parent = parent.parentElement) {
        if (candidateSet.has(parent)) return false;
      }
      return true;
    });
    const sourceNodes = topLevelNodes.length ? topLevelNodes : [textNode];
    const text = sourceNodes
      .map((node) => (node.innerText || node.textContent || "").trim())
      .filter(Boolean)
      .join("\n")
      .trim();
    if (!canTranslateText(text)) return "";
    return text;
  }

  function showMessageTranslation(message, sourceNode, original, hash, value, targetLanguage, sourceLanguage = "", direction = "incoming") {
    let card = message.querySelector(":scope > .wtx-translation");
    if (!card) {
      card = document.createElement("div");
      card.className = "wtx-translation";
      card.setAttribute("aria-live", "polite");
      message.append(card);
    }
    card.dataset.wtxHash = hash;
    card.dataset.wtxTarget = targetLanguage;
    card.dataset.wtxDirection = direction;
    if (sourceLanguage) card.dataset.wtxSourceLanguage = sourceLanguage;
    card.lang = targetLanguage;
    card.dir = targetLanguage === "ar" ? "rtl" : "auto";
    card.innerHTML = "";
    const label = document.createElement("span");
    label.className = "wtx-label";
    label.textContent = `译文 · ${LANGUAGES[targetLanguage]?.name || targetLanguage}`;
    const body = document.createElement("span");
    body.className = "wtx-body";
    body.lang = targetLanguage;
    body.dir = targetLanguage === "ar" ? "rtl" : "auto";
    body.textContent = value;
    card.append(label, body);
    translated.set(message, { hash, targetLanguage });
    message.dataset.wtxSourceHash = hashText(original);
    sourceNode.dataset.wtxTextHash = hash;
  }

  function isAutomaticTranslationEnabled(direction) {
    return direction === "incoming" ? settings.autoIncoming : settings.autoOutgoing;
  }

  async function translateMessage(message, sourceNode, original, hash, direction, targetLanguage) {
    const old = translated.get(message);
    if (pending.get(message) === hash) return;
    if (old?.hash === hash && old?.targetLanguage === targetLanguage) return;
    pending.set(message, hash);
    try {
      const result = await translate(original, targetLanguage, "auto", recentConversationContext(message));
      if (pending.get(message) !== hash || !isAutomaticTranslationEnabled(direction)) return;
      translationNoticeShown = false;
      const detected = normalizeDetectedLanguage(result.sourceLanguage);
      if (detected && direction === "incoming") {
        detectedLanguages.set(message, detected);
        message.dataset.wtxSourceLanguage = detected;
        sourceNode.dataset.wtxSourceLanguage = detected;
      }
      if (result.text !== original) {
        showMessageTranslation(message, sourceNode, original, hash, result.text, targetLanguage, detected, direction);
      }
      else {
        message.querySelector(":scope > .wtx-translation")?.remove();
        translated.set(message, { hash, targetLanguage });
      }
    } catch (error) {
      if (pending.get(message) !== hash || !isAutomaticTranslationEnabled(direction)) return;
      if (!translationNoticeShown) {
        translationNoticeShown = true;
        showFloatingNotice(error?.message || "自动翻译暂不可用，请检查翻译设置后重试。", true);
      }
      translated.set(message, { hash, targetLanguage });
    } finally {
      if (pending.get(message) === hash) pending.delete(message);
    }
  }

  function getConversationTextNodes() {
    const seenMessages = new Set();
    return [...document.querySelectorAll(TEXT_SELECTOR)].filter((node) => {
      if (node.closest(".wtx-translation") || isQuotedTextNode(node)) return false;
      const message = findMessageElement(node);
      if (!message || seenMessages.has(message) || !getMessageText(node)) return false;
      seenMessages.add(message);
      return true;
    });
  }

  function getIncomingTextNodes() {
    return getConversationTextNodes().filter((node) => {
      const message = findMessageElement(node);
      return message && messageDirection(message, node) === "incoming";
    });
  }

  function scheduleScan() {
    clearTimeout(scanTimer);
    scanTimer = setTimeout(scanMessages, 250);
  }

  function scanMessages() {
    if (!document.querySelector("#main")) return;
    ensureComposeButton();
    if (!settings.autoIncoming && !settings.autoOutgoing) return;
    const localIncomingUnsupported = settings.translationProvider === "local" && settings.autoIncoming && settings.incomingTarget !== "zh";
    if (settings.translationProvider === "local" && !localReady && (!localIncomingUnsupported || settings.autoOutgoing)) {
      ensureSetupBanner();
      return;
    }
    if (localIncomingUnsupported) {
      if (!translationNoticeShown) {
        translationNoticeShown = true;
        showFloatingNotice("本机模式仅支持将西班牙语译成中文；多语言请切换 DeepSeek Agent 模式。", true);
      }
    }
    for (const sourceNode of getConversationTextNodes()) {
      const message = findMessageElement(sourceNode);
      if (!message) continue;
      const direction = messageDirection(message, sourceNode);
      if (!direction || !isAutomaticTranslationEnabled(direction)) continue;
      if (direction === "incoming" && localIncomingUnsupported) continue;
      const original = getMessageText(sourceNode);
      if (!original) continue;
      const hash = hashText(original);
      const targetLanguage = direction === "incoming" ? settings.incomingTarget : "zh";
      const old = translated.get(message);
      if (old?.hash === hash && old?.targetLanguage === targetLanguage) continue;
      const cachedCard = message.querySelector(":scope > .wtx-translation");
      if (cachedCard?.dataset.wtxHash === hash && cachedCard?.dataset.wtxTarget === targetLanguage) {
        cachedCard.dataset.wtxDirection = direction;
        translated.set(message, { hash, targetLanguage });
        const detected = normalizeDetectedLanguage(
          message.dataset.wtxSourceLanguage || cachedCard.dataset.wtxSourceLanguage || sourceNode.dataset.wtxSourceLanguage,
        );
        if (detected && direction === "incoming") {
          detectedLanguages.set(message, detected);
          message.dataset.wtxSourceLanguage = detected;
          sourceNode.dataset.wtxSourceLanguage = detected;
        }
        continue;
      }
      if (message.dataset.wtxSourceHash !== hash) {
        delete message.dataset.wtxSourceLanguage;
        delete sourceNode.dataset.wtxSourceLanguage;
      }
      // Avoid spending a translation request on text that is already mostly
      // Chinese, the target language for outgoing history translations.
      if (targetLanguage === "zh" && isMostlyChinese(original)) {
        message.querySelector(":scope > .wtx-translation")?.remove();
        translated.set(message, { hash, targetLanguage });
        continue;
      }
      translateMessage(message, sourceNode, original, hash, direction, targetLanguage);
    }
  }

  function findComposer() {
    const selectors = [
      '#main footer [contenteditable="true"][role="textbox"]',
      '#main footer [contenteditable="true"]',
      '#main [data-testid="conversation-compose-box-input"]',
    ];
    for (const selector of selectors) {
      const candidates = [...document.querySelectorAll(selector)];
      const found = candidates.find((node) => node.isContentEditable && node.getClientRects().length);
      if (found) return found;
    }
    return null;
  }

  function ensureComposeButton() {
    if (!document.querySelector("#main")) return;
    if (document.querySelector("#wtx-compose-button")) return;
    const composer = findComposer();
    if (!composer) return;
    const footer = composer.closest("footer");
    const button = document.createElement("button");
    button.id = "wtx-compose-button";
    button.type = "button";
    button.textContent = "翻译草稿";
    button.title = "按扩展设置翻译输入框中的草稿；不会自动发送";
    button.addEventListener("click", translateComposer);
    if (footer) footer.insertBefore(button, footer.lastElementChild);
    else {
      button.dataset.floating = "true";
      document.body.append(button);
    }
  }

  function ensureSetupBanner() {
    if (settings.translationProvider !== "local" || localReady || setupNode?.isConnected || !document.querySelector("#main")) return;
    const banner = document.createElement("section");
    banner.id = "wtx-setup";
    banner.setAttribute("role", "status");
    const title = document.createElement("strong");
    title.textContent = "WhatsApp 本机翻译尚未启动";
    const detail = document.createElement("span");
    detail.textContent = "首次点击会准备西语↔中文语言包。此模式只在本机处理聊天文字。";
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "启动本机翻译";
    button.addEventListener("click", () => startLocalTranslation());
    banner.append(title, detail, button);
    document.body.append(banner);
    setupNode = banner;
  }

  function startLocalTranslation() {
    if (localReady) return Promise.resolve(true);
    if (startupTask) return startupTask;
    ensureSetupBanner();
    const banner = setupNode;
    const button = banner?.querySelector("button");
    const detail = banner?.querySelector("span");
    if (button) {
      button.disabled = true;
      button.textContent = "正在准备…";
    }
    startupTask = requestBridge("prepare", {}, (message) => {
      if (detail?.isConnected) detail.textContent = message;
    }).then(() => {
      localReady = true;
      setupNode?.remove();
      setupNode = null;
      scheduleScan();
      showFloatingNotice("本机翻译已启动：客户消息会显示中文译文。", false);
      return true;
    }).catch((error) => {
      if (detail?.isConnected) detail.textContent = error?.message || "准备失败，请检查 Chrome 版本和网络后重试。";
      if (button?.isConnected) {
        button.disabled = false;
        button.textContent = "重试启动";
      }
      showFloatingNotice("本机语言包准备失败，请稍后重试。", true);
      return false;
    }).finally(() => {
      startupTask = null;
    });
    return startupTask;
  }

  function closePreview() {
    previewNode?.remove();
    previewNode = null;
  }

  function textFromComposer(composer) {
    return (composer.innerText || composer.textContent || "").trim();
  }

  function getIncomingMessageEntries() {
    return getIncomingTextNodes().map((node) => ({
      node,
      message: findMessageElement(node),
      text: getMessageText(node),
    })).filter(({ node, message, text }) => (
      message && messageDirection(message, node) === "incoming" && text
    ));
  }

  function getStoredDetectedLanguage(entry) {
    if (!entry?.message) return "";
    const card = entry.message.querySelector(":scope > .wtx-translation");
    return normalizeDetectedLanguage(
      detectedLanguages.get(entry.message) ||
      entry.message.dataset.wtxSourceLanguage ||
      card?.dataset.wtxSourceLanguage ||
      entry.node.dataset.wtxSourceLanguage,
    );
  }

  async function resolveOutgoingLanguage() {
    if (settings.outgoingTarget !== "auto") return settings.outgoingTarget;
    if (settings.translationProvider === "local") return "es";
    const incoming = getIncomingMessageEntries();
    const latest = incoming.at(-1);
    if (!latest) return "";
    const storedLanguage = getStoredDetectedLanguage(latest);
    if (storedLanguage) return storedLanguage;

    const previousLanguage = incoming.slice(0, -1).reverse()
      .map((entry) => getStoredDetectedLanguage(entry))
      .find(Boolean) || "";
    if (previousLanguage && latest.text.length <= 4) return previousLanguage;

    let response;
    try {
      response = await chrome.runtime.sendMessage({
        type: "wtx-native-detect-language",
        text: latest.text,
        context: recentConversationContext(latest.message),
      });
    } catch (error) {
      if (previousLanguage) {
        showFloatingNotice(`无法连接语言识别服务，已沿用本会话最近识别的${LANGUAGES[previousLanguage]?.name || "语言"}。`, false);
        return previousLanguage;
      }
      throw error;
    }
    if (!response?.ok) {
      if (previousLanguage) {
        showFloatingNotice(`无法识别最新消息语种，已沿用本会话最近识别的${LANGUAGES[previousLanguage]?.name || "语言"}。`, false);
        return previousLanguage;
      }
      throw new Error(response?.error || "无法识别客户语言，请手动选择回复语言。");
    }
    const detected = normalizeDetectedLanguage(response.sourceLanguage);
    if (detected) {
      detectedLanguages.set(latest.message, detected);
      latest.message.dataset.wtxSourceLanguage = detected;
      latest.node.dataset.wtxSourceLanguage = detected;
      const card = latest.message.querySelector(":scope > .wtx-translation");
      if (card) card.dataset.wtxSourceLanguage = detected;
    } else if (previousLanguage) {
      showFloatingNotice(`最新消息语种不明确，已沿用本会话最近识别的${LANGUAGES[previousLanguage]?.name || "语言"}。`, false);
      return previousLanguage;
    }
    return detected;
  }

  function recentConversationContext(message) {
    const nodes = getConversationTextNodes();
    const currentIndex = message
      ? nodes.findIndex((node) => findMessageElement(node) === message)
      : nodes.length;
    if (currentIndex < 0) return "";
    return nodes.slice(Math.max(0, currentIndex - 3), currentIndex)
      .map((node) => {
        const text = getMessageText(node);
        if (!text) return "";
        const message = findMessageElement(node);
        return `${message && messageDirection(message, node) === "outgoing" ? "Supplier" : "Customer"}: ${text}`;
      })
      .filter(Boolean)
      .join("\n")
      .slice(-900);
  }

  function composerHasCommittedText(composer, expectedText) {
    if (textFromComposer(composer) !== expectedText) return false;
    const lexicalNodes = [...composer.querySelectorAll('[data-lexical-text="true"]')];
    return lexicalNodes.length > 0 && lexicalNodes.map((node) => node.textContent || "").join("") === expectedText;
  }

  function selectComposerContents(composer, selection) {
    composer.focus({ preventScroll: true });
    const range = document.createRange();
    range.selectNodeContents(composer);
    selection.removeAllRanges();
    selection.addRange(range);
  }

  function dispatchPlainTextPaste(composer, selection, text) {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", text);
    selectComposerContents(composer, selection);
    return composer.dispatchEvent(new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData,
    }));
  }

  async function replaceComposerText(composer, originalText, translatedText) {
    composer.focus({ preventScroll: true });
    const selection = window.getSelection();
    if (!selection) return false;
    const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

    // WhatsApp uses Lexical. Route the edit through its paste handler first;
    // changing only the DOM can leave the visible draft out of sync with the
    // editor model and the eventual sent message.
    try { dispatchPlainTextPaste(composer, selection, translatedText); } catch {}
    await nextFrame();
    if (composerHasCommittedText(composer, translatedText)) return true;

    selectComposerContents(composer, selection);
    composer.dispatchEvent(new InputEvent("beforeinput", {
      bubbles: true,
      cancelable: true,
      inputType: "insertText",
      data: translatedText,
    }));
    await nextFrame();
    if (composerHasCommittedText(composer, translatedText)) return true;

    // Keep execCommand as a browser-native fallback for WhatsApp builds that
    // still accept editing commands but do not handle synthetic beforeinput.
    selectComposerContents(composer, selection);
    try { document.execCommand("insertText", false, translatedText); } catch {}
    await nextFrame();
    if (composerHasCommittedText(composer, translatedText)) return true;

    // Do not mutate WhatsApp's editor DOM directly: that can make the visible
    // text diverge from the editor's internal draft. Restore the user's text
    // through Lexical-compatible paths when native insertion did not complete.
    if (textFromComposer(composer) !== originalText) {
      try { dispatchPlainTextPaste(composer, selection, originalText); } catch {}
      await nextFrame();
      if (textFromComposer(composer) !== originalText) {
        selectComposerContents(composer, selection);
        composer.dispatchEvent(new InputEvent("beforeinput", {
          bubbles: true,
          cancelable: true,
          inputType: "insertText",
          data: originalText,
        }));
        await nextFrame();
      }
      if (textFromComposer(composer) !== originalText) {
        selectComposerContents(composer, selection);
        try { document.execCommand("insertText", false, originalText); } catch {}
        await nextFrame();
      }
    }
    return false;
  }

  function makePreview(original, translatedText, targetLanguage) {
    closePreview();
    const panel = document.createElement("section");
    panel.id = "wtx-preview";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", `${LANGUAGES[targetLanguage]?.name || targetLanguage}翻译预览`);
    const heading = document.createElement("div");
    heading.className = "wtx-preview-heading";
    heading.textContent = `${LANGUAGES[targetLanguage]?.name || targetLanguage}预览`;
    const source = document.createElement("div");
    source.className = "wtx-preview-source";
    source.textContent = original;
    const result = document.createElement("div");
    result.className = "wtx-preview-result";
    result.textContent = translatedText;
    result.lang = targetLanguage;
    result.dir = targetLanguage === "ar" ? "rtl" : "auto";
    const actions = document.createElement("div");
    actions.className = "wtx-preview-actions";
    const insert = document.createElement("button");
    insert.type = "button";
    insert.textContent = "替换输入内容";
    insert.addEventListener("click", async () => {
      const composer = findComposer();
      if (!composer) return;
      if (textFromComposer(composer) !== original) {
        showFloatingNotice("输入内容已变化，请重新翻译，避免覆盖新草稿。", true);
        return;
      }
      if (!await replaceComposerText(composer, original, translatedText)) {
        try {
          await navigator.clipboard.writeText(translatedText);
          selectComposerContents(composer, window.getSelection());
          showFloatingNotice("WhatsApp 拦截了自动替换。译文已复制并选中原草稿，按 ⌘V（Windows/Linux 按 Ctrl+V）即可替换。", true);
        } catch {
          showFloatingNotice("WhatsApp 拦截了自动替换；原草稿已保留，请点“复制译文”后粘贴。", true);
        }
        return;
      }
      closePreview();
      showFloatingNotice("译文已放入草稿，请检查后自行发送。", false);
    });
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "wtx-secondary";
    copy.textContent = "复制译文";
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(translatedText);
        showFloatingNotice("译文已复制，可以粘贴到输入框。", false);
      } catch {
        showFloatingNotice("无法访问剪贴板，请手动复制预览文字。", true);
      }
    });
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "wtx-secondary";
    cancel.textContent = "取消";
    cancel.addEventListener("click", closePreview);
    actions.append(insert, copy, cancel);
    panel.append(heading, source, result, actions);
    document.body.append(panel);
    previewNode = panel;
  }

  async function translateComposer() {
    const composer = findComposer();
    const original = composer ? textFromComposer(composer) : "";
    if (!original) {
      showFloatingNotice("先在 WhatsApp 输入框里写一段中文。", true);
      return;
    }
    const button = document.querySelector("#wtx-compose-button");
    if (button) {
      button.disabled = true;
      button.textContent = "识别语言…";
    }
    try {
      const targetLanguage = await resolveOutgoingLanguage();
      if (!targetLanguage) {
        showFloatingNotice("还没有检测到客户语言。先选择一种回复语言，或等客户发来一条文字消息。", true);
        return;
      }
      if (settings.translationProvider === "local" && targetLanguage !== "es") {
        showFloatingNotice("本机模式目前只能把中文回复译成西班牙语；多语言请切换 DeepSeek Agent 模式。", true);
        return;
      }
      if (button) button.textContent = "翻译中…";
      if (settings.translationProvider === "local" && !localReady && !await startLocalTranslation()) return;
      const result = await translate(original, targetLanguage, "zh", recentConversationContext(null));
      if (result.text === original) {
        showFloatingNotice(`这段文字已经是${LANGUAGES[targetLanguage]?.name || "目标语言"}。`, false);
      } else {
        makePreview(original, result.text, targetLanguage);
      }
    } catch (error) {
      showFloatingNotice(error?.message || "翻译失败，请检查当前翻译设置。", true);
    } finally {
      if (button?.isConnected) {
        button.disabled = false;
        button.textContent = "翻译草稿";
      }
    }
  }

  function showFloatingNotice(message, isError) {
    const previous = document.querySelector("#wtx-notice");
    previous?.remove();
    const notice = document.createElement("div");
    notice.id = "wtx-notice";
    notice.className = isError ? "wtx-notice wtx-error" : "wtx-notice";
    notice.textContent = message;
    document.body.append(notice);
    setTimeout(() => notice.remove(), 4800);
  }

  async function initialize() {
    settings = { ...DEFAULTS, ...(await chrome.storage.sync.get(DEFAULTS)) };
    if (settings.translationProvider === "deepl") settings.translationProvider = "deepseek";
    scheduleScan();
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "sync") return;
      for (const [key, change] of Object.entries(changes)) {
        settings[key] = key === "translationProvider" && change.newValue === "deepl" ? "deepseek" : change.newValue;
      }
      const translationSettingChanged = ["translationProvider", "incomingTarget"].some((key) => changes[key]);
      if (translationSettingChanged) {
        translated = new WeakMap();
        pending = new WeakMap();
        document.querySelectorAll(".wtx-translation").forEach((node) => node.remove());
        translationNoticeShown = false;
      }
      if (changes.autoIncoming?.newValue === false) {
        document.querySelectorAll('.wtx-translation[data-wtx-direction="incoming"]').forEach((node) => node.remove());
        setupNode?.remove();
        setupNode = null;
        translated = new WeakMap();
      } else if (changes.autoIncoming?.newValue === true) {
        translated = new WeakMap();
        if (!localReady) ensureSetupBanner();
      }
      if (changes.autoOutgoing?.newValue === false) {
        document.querySelectorAll('.wtx-translation[data-wtx-direction="outgoing"]').forEach((node) => node.remove());
        translated = new WeakMap();
      } else if (changes.autoOutgoing?.newValue === true) {
        translated = new WeakMap();
        if (!localReady) ensureSetupBanner();
      }
      if (changes.autoIncoming?.newValue === false && changes.autoOutgoing?.newValue === false) {
        document.querySelectorAll("#wtx-preview, #wtx-notice").forEach((node) => node.remove());
        previewNode = null;
      }
      scheduleScan();
    });
    const observer = new MutationObserver(scheduleScan);
    observer.observe(document.documentElement, { childList: true, subtree: true });
    scheduleScan();
  }

  initialize().catch(() => showFloatingNotice("翻译扩展无法启动，请重新加载 WhatsApp Web。", true));
})();
