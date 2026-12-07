const NATIVE_HOST = "com.tocvue.whatsapp_translator";
const REQUEST_TYPE = "wtx-native-translate";
const STATUS_TYPE = "wtx-native-status";
const TEST_KEY_TYPE = "wtx-deepseek-test-key";
const SAVE_KEY_TYPE = "wtx-deepseek-save-key";
const DETECT_TYPE = "wtx-native-detect-language";
const ALLOWED_TARGETS = new Set(["ZH", "EN", "ES", "FR", "DE", "PT-BR", "PT-PT", "AR", "IT", "KO", "JA"]);
const ALLOWED_SOURCES = new Set(["ZH", "EN", "ES", "FR", "DE", "PT", "AR", "IT", "KO", "JA"]);
const testedKeys = new Map();

function callNativeHost(payload) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let port;
    const timeout = setTimeout(() => finish(new Error("云端翻译连接超时，请重试。")), 60000);

    function finish(error, response) {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      try { port?.disconnect(); } catch {}
      if (error) reject(error);
      else resolve(response);
    }

    try {
      port = chrome.runtime.connectNative(NATIVE_HOST);
      port.onMessage.addListener((response) => finish(null, response));
      port.onDisconnect.addListener(() => {
        const message = chrome.runtime.lastError?.message;
        finish(new Error(message || "云端翻译助手未安装，请先运行扩展目录中的安装配置脚本。"));
      });
      port.postMessage(payload);
    } catch (error) {
      finish(new Error(error?.message || "无法连接云端翻译助手。"));
    }
  });
}

function isExtensionSettingsPage(sender) {
  return sender.id === chrome.runtime.id && sender.url?.startsWith(`chrome-extension://${chrome.runtime.id}/`);
}

async function digestKey(apiKey) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(apiKey));
  return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, "0")).join("");
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !message || typeof message !== "object") return false;

  if (message.type === STATUS_TYPE) {
    callNativeHost({ action: "status" }).then(sendResponse).catch((error) => {
      sendResponse({ ok: false, configured: false, error: error.message });
    });
    return true;
  }

  if (message.type === TEST_KEY_TYPE) {
    if (!isExtensionSettingsPage(sender)) return false;
    const apiKey = typeof message.apiKey === "string" ? message.apiKey.trim() : "";
    if (apiKey.length < 8 || apiKey.length > 4096 || /[\r\n\0]/.test(apiKey)) {
      sendResponse({ ok: false, error: "API Key 格式无效，请检查后重试。" });
      return false;
    }
    (async () => {
      const result = await callNativeHost({ action: "test_key", apiKey });
      if (!result?.ok) return result || { ok: false, error: "连接测试失败。" };
      const testToken = crypto.randomUUID();
      testedKeys.clear();
      testedKeys.set(testToken, await digestKey(apiKey));
      return { ok: true, testToken, message: "DeepSeek Flash 连接成功。" };
    })().then(sendResponse).catch((error) => sendResponse({ ok: false, error: error?.message || "连接测试失败。" }));
    return true;
  }

  if (message.type === SAVE_KEY_TYPE) {
    if (!isExtensionSettingsPage(sender)) return false;
    const apiKey = typeof message.apiKey === "string" ? message.apiKey.trim() : "";
    const testToken = typeof message.testToken === "string" ? message.testToken : "";
    if (!apiKey || !testToken || /[\r\n\0]/.test(apiKey)) {
      sendResponse({ ok: false, error: "请先输入 API Key 并测试连接。" });
      return false;
    }
    (async () => {
      const knownDigest = testedKeys.get(testToken);
      if (!knownDigest || knownDigest !== await digestKey(apiKey)) {
        return { ok: false, error: "此 Key 尚未通过连接测试，请重新测试后保存。" };
      }
      const result = await callNativeHost({ action: "save_key", apiKey });
      if (result?.ok) testedKeys.delete(testToken);
      return result || { ok: false, error: "保存 API Key 失败。" };
    })().then(sendResponse).catch((error) => sendResponse({ ok: false, error: error?.message || "保存 API Key 失败。" }));
    return true;
  }

  if (message.type === DETECT_TYPE) {
    if (!sender.url?.startsWith("https://web.whatsapp.com/")) return false;
    const { text, context = "" } = message;
    if (typeof text !== "string" || !text.trim() || text.length > 2400) {
      sendResponse({ ok: false, error: "用于识别语言的客户消息为空或过长。" });
      return false;
    }
    if (typeof context !== "string" || context.length > 1200) {
      sendResponse({ ok: false, error: "语言识别上下文过长，请稍后重试。" });
      return false;
    }
    callNativeHost({ action: "detect_language", text, context })
      .then(sendResponse)
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message.type !== REQUEST_TYPE || !sender.url?.startsWith("https://web.whatsapp.com/")) return false;
  const { text, targetLanguage, sourceLanguage = "auto", context = "" } = message;
  if (typeof text !== "string" || !text.trim() || text.length > 2400) {
    sendResponse({ ok: false, error: "翻译文字为空或超过 2400 字。" });
    return false;
  }
  if (!ALLOWED_TARGETS.has(targetLanguage) || (sourceLanguage !== "auto" && !ALLOWED_SOURCES.has(sourceLanguage))) {
    sendResponse({ ok: false, error: "所选语言暂不支持云端翻译。" });
    return false;
  }
  if (typeof context !== "string" || context.length > 1200) {
    sendResponse({ ok: false, error: "翻译上下文过长，请缩短聊天内容。" });
    return false;
  }

  callNativeHost({ action: "translate", text, targetLanguage, sourceLanguage, context })
    .then(sendResponse)
    .catch((error) => sendResponse({ ok: false, error: error.message }));
  return true;
});
