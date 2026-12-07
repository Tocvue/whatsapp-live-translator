const DEFAULTS = {
  autoIncoming: true,
  autoOutgoing: true,
  translationProvider: "local",
  incomingTarget: "zh",
  outgoingTarget: "auto",
};

const enabledInput = document.querySelector("#enabled");
const outgoingEnabledInput = document.querySelector("#outgoing-enabled");
const providerInput = document.querySelector("#provider");
const incomingTargetInput = document.querySelector("#incoming-target");
const outgoingTargetInput = document.querySelector("#outgoing-target");
const providerNote = document.querySelector("#provider-note");
const statusEl = document.querySelector("#status");
const cloudSetup = document.querySelector("#cloud-setup");
const apiKeyInput = document.querySelector("#api-key");
const testApiKeyButton = document.querySelector("#test-api-key");
const saveApiKeyButton = document.querySelector("#save-api-key");
const keyStatusEl = document.querySelector("#key-status");
let successfulTestToken = "";

function setStatus(message, isError = false) {
  statusEl.textContent = message;
  statusEl.classList.toggle("error", isError);
}

function setKeyStatus(message, isError = false) {
  keyStatusEl.textContent = message;
  keyStatusEl.classList.toggle("error", isError);
}

function nativeHostError(message) {
  if (/native messaging host not found/i.test(message || "")) {
    return "本机助手尚未注册。请运行扩展目录中的 native-host/install.command 后重试。";
  }
  if (/access to the specified native messaging host is forbidden/i.test(message || "")) {
    return "本机助手未授权此扩展。请重新运行 native-host/install.command 注册当前扩展 ID。";
  }
  return message || "本机翻译助手未安装。请先运行 native-host/install.command。";
}

function updateProviderUI() {
  const isCloud = providerInput.value === "deepseek";
  if (!isCloud && incomingTargetInput.value !== "zh") incomingTargetInput.value = "zh";
  if (!isCloud && !["auto", "es"].includes(outgoingTargetInput.value)) outgoingTargetInput.value = "auto";
  for (const option of incomingTargetInput.options) option.disabled = !isCloud && option.value !== "zh";
  for (const option of outgoingTargetInput.options) option.disabled = !isCloud && !["auto", "es"].includes(option.value);
  providerNote.textContent = isCloud
    ? "DeepSeek Flash 翻译 Agent 支持英语、德语等多语言，会结合会话上下文理解短句、口语和拼写错误。需要本机助手和你自己的 API Key。"
    : "本机处理聊天文字；仅支持西班牙语↔中文。切换 DeepSeek Agent 可启用多语言。";
  cloudSetup.hidden = !isCloud;
}

async function checkCloudStatus() {
  try {
    const result = await chrome.runtime.sendMessage({ type: "wtx-native-status" });
    if (result?.ok && result.configured) {
      setKeyStatus("已保存到本机 macOS 钥匙串。", false);
      if (providerInput.value === "deepseek") setStatus("DeepSeek Flash 已就绪；客户聊天文字会发送到 DeepSeek。", false);
    } else if (result?.ok) {
      setKeyStatus("尚未保存 API Key。", false);
      if (providerInput.value === "deepseek") setStatus("请先输入 API Key，测试连接并保存。", true);
    } else {
      const error = nativeHostError(result?.error);
      setKeyStatus(error, true);
      if (providerInput.value === "deepseek") setStatus(error, true);
    }
  } catch {
    const error = "本机助手尚未注册。请运行扩展目录中的 native-host/install.command 后重试。";
    setKeyStatus(error, true);
    if (providerInput.value === "deepseek") setStatus(error, true);
  }
}

async function testApiKey() {
  const apiKey = apiKeyInput.value.trim();
  successfulTestToken = "";
  saveApiKeyButton.disabled = true;
  if (!apiKey) {
    setKeyStatus("请先输入 DeepSeek API Key。", true);
    return;
  }
  testApiKeyButton.disabled = true;
  testApiKeyButton.textContent = "正在测试…";
  setKeyStatus("正在连接 DeepSeek Flash…", false);
  try {
    const result = await chrome.runtime.sendMessage({ type: "wtx-deepseek-test-key", apiKey });
    if (!result?.ok || !result.testToken) {
      setKeyStatus(result?.error || "连接测试失败，请检查 Key 和账户状态。", true);
      return;
    }
    successfulTestToken = result.testToken;
    saveApiKeyButton.disabled = false;
    setKeyStatus("连接成功。确认无误后点“保存”写入本机钥匙串。", false);
  } catch (error) {
    setKeyStatus(error?.message || "连接测试失败。", true);
  } finally {
    testApiKeyButton.disabled = false;
    testApiKeyButton.textContent = "测试连接";
  }
}

async function saveApiKey() {
  const apiKey = apiKeyInput.value.trim();
  if (!successfulTestToken || !apiKey) {
    saveApiKeyButton.disabled = true;
    setKeyStatus("请先测试当前 API Key。", true);
    return;
  }
  saveApiKeyButton.disabled = true;
  testApiKeyButton.disabled = true;
  setKeyStatus("正在安全保存到本机钥匙串…", false);
  try {
    const result = await chrome.runtime.sendMessage({
      type: "wtx-deepseek-save-key",
      apiKey,
      testToken: successfulTestToken,
    });
    if (!result?.ok) {
      setKeyStatus(result?.error || "保存失败，请重新测试后再试。", true);
      return;
    }
    successfulTestToken = "";
    apiKeyInput.value = "";
    setKeyStatus("API Key 已保存到本机 macOS 钥匙串。", false);
    await checkCloudStatus();
  } catch (error) {
    setKeyStatus(error?.message || "保存失败，请重新测试后再试。", true);
  } finally {
    testApiKeyButton.disabled = false;
    saveApiKeyButton.disabled = true;
  }
}

async function loadSettings() {
  const settings = { ...DEFAULTS, ...(await chrome.storage.sync.get(DEFAULTS)) };
  if (settings.translationProvider === "deepl") {
    settings.translationProvider = "deepseek";
    await chrome.storage.sync.set({ translationProvider: "deepseek" });
  }
  enabledInput.checked = settings.autoIncoming;
  outgoingEnabledInput.checked = settings.autoOutgoing;
  providerInput.value = settings.translationProvider;
  incomingTargetInput.value = settings.incomingTarget;
  outgoingTargetInput.value = settings.outgoingTarget;
  updateProviderUI();
  if (settings.translationProvider === "deepseek") await checkCloudStatus();
  else setStatus("本机模式可用。首次在聊天页点击“启动本机翻译”会下载语言包。", false);
  if (settings.translationProvider !== "deepseek") await checkCloudStatus();
}

async function saveSettings() {
  updateProviderUI();
  const settings = {
    autoIncoming: enabledInput.checked,
    autoOutgoing: outgoingEnabledInput.checked,
    translationProvider: providerInput.value,
    incomingTarget: incomingTargetInput.value,
    outgoingTarget: outgoingTargetInput.value,
  };
  await chrome.storage.sync.set(settings);
  if (providerInput.value === "deepseek") await checkCloudStatus();
  else setStatus("设置已保存。本机翻译只支持西班牙语↔中文。", false);
}

for (const input of [enabledInput, outgoingEnabledInput, providerInput, incomingTargetInput, outgoingTargetInput]) {
  input.addEventListener("change", () => saveSettings().catch(() => setStatus("无法保存扩展设置。", true)));
}

loadSettings().catch(() => setStatus("无法读取扩展设置。", true));

apiKeyInput.addEventListener("input", () => {
  successfulTestToken = "";
  saveApiKeyButton.disabled = true;
  setKeyStatus(apiKeyInput.value ? "Key 已输入；请测试连接后保存。" : "", false);
});
testApiKeyButton.addEventListener("click", () => testApiKey());
saveApiKeyButton.addEventListener("click", () => saveApiKey());
