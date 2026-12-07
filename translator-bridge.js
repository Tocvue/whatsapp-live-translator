(() => {
  const EVENT_NAME = "wtx:request";
  const RESPONSE_MARKER = "__wtxTranslatorBridge";
  const translatorSessions = new Map();
  let ready = false;
  let preparation;

  function reply(id, result) {
    window.postMessage({ [RESPONSE_MARKER]: true, id, ...result }, location.origin);
  }

  function createTask(create) {
    try {
      return Promise.resolve(create());
    } catch (error) {
      return Promise.reject(error);
    }
  }

  function createTranslator(sourceLanguage, targetLanguage, id, label) {
    return createTask(() => Translator.create({
      sourceLanguage,
      targetLanguage,
      monitor(monitor) {
        monitor.addEventListener("downloadprogress", (event) => {
          reply(id, { type: "progress", message: `${label}语言包下载中 ${Math.round(event.loaded * 100)}%…` });
        });
      }
    }));
  }

  function ensureTranslator(sourceLanguage, targetLanguage, id, label) {
    const key = `${sourceLanguage}>${targetLanguage}`;
    if (translatorSessions.has(key)) return Promise.resolve(translatorSessions.get(key));
    return createTranslator(sourceLanguage, targetLanguage, id, label).then((session) => {
      translatorSessions.set(key, session);
      return session;
    });
  }

  function prepare(id) {
    if (ready && translatorSessions.has("es>zh")) {
      reply(id, { type: "result", ok: true });
      return;
    }
    if (preparation) {
      preparation.then(() => reply(id, { type: "result", ok: true })).catch((error) => {
        reply(id, { type: "result", ok: false, error: error?.message || "本机语言包准备失败。" });
      });
      return;
    }
    if (!navigator.userActivation?.isActive) {
      reply(id, { type: "result", ok: false, error: "请点击聊天页里的“启动本机翻译”按钮。" });
      return;
    }
    if (!("Translator" in self)) {
      reply(id, { type: "result", ok: false, error: "请更新到桌面版 Chrome 138 或更新版本。" });
      return;
    }

    // Prepare only the incoming direction here. Chrome requires a separate
    // user gesture for each downloadable translation model.
    preparation = ensureTranslator("es", "zh", id, "西班牙语→中文").then(() => {
      ready = true;
    }).finally(() => {
      preparation = null;
    });
    preparation.then(() => reply(id, { type: "result", ok: true })).catch((error) => {
      reply(id, { type: "result", ok: false, error: error?.message || "本机语言包准备失败。" });
    });
  }

  async function translate(id, text, targetLanguage) {
    if (typeof text !== "string" || text.length > 2400 || !["zh", "es"].includes(targetLanguage)) {
      reply(id, { type: "result", ok: false, error: "翻译内容或目标语言无效。" });
      return;
    }

    try {
      const sourceLanguage = targetLanguage === "zh" ? "es" : "zh";
      if (sourceLanguage === targetLanguage) {
        reply(id, { type: "result", ok: true, text, sourceLanguage });
        return;
      }
      const label = targetLanguage === "zh" ? "西班牙语→中文" : "中文→西班牙语";
      if (!translatorSessions.has(`${sourceLanguage}>${targetLanguage}`) && !navigator.userActivation?.isActive) {
        reply(id, {
          type: "result",
          ok: false,
          error: "请点击翻译按钮，按提示准备该方向的本机语言包。",
        });
        return;
      }
      const session = await ensureTranslator(sourceLanguage, targetLanguage, id, label);
      const translatedText = await session.translate(text);
      reply(id, { type: "result", ok: true, text: translatedText, sourceLanguage });
    } catch (error) {
      reply(id, { type: "result", ok: false, error: error?.message || "本机翻译失败。" });
    }
  }

  document.addEventListener(EVENT_NAME, (event) => {
    let detail = event.detail;
    if (typeof detail === "string") {
      try {
        detail = JSON.parse(detail);
      } catch {
        return;
      }
    }
    if (!detail || typeof detail.id !== "string") return;
    if (detail.action === "prepare") prepare(detail.id);
    else if (detail.action === "translate") translate(detail.id, detail.text, detail.targetLanguage);
  });

  async function resumeIfModelsAreReady() {
    if (!("Translator" in self)) return;
    try {
      const states = await Promise.all([
        Translator.availability({ sourceLanguage: "es", targetLanguage: "zh" }),
        Translator.availability({ sourceLanguage: "zh", targetLanguage: "es" }),
      ]);
      if (!states.every((state) => state === "available")) return;
      const sessions = await Promise.all([
        ensureTranslator("es", "zh", "__resume__", "西班牙语→中文"),
        ensureTranslator("zh", "es", "__resume__", "中文→西班牙语"),
      ]);
      void sessions;
      ready = true;
      reply("__resume__", { type: "ready" });
    } catch {
      // The in-page start button remains available for an explicit retry.
    }
  }

  resumeIfModelsAreReady();
})();
