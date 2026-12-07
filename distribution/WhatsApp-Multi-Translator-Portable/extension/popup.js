const DEFAULTS = {
  autoIncoming: true,
  autoOutgoing: true,
  translationProvider: "deepseek",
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
const clearApiKeyButton = document.querySelector("#clear-api-key");
const keyStatusEl = document.querySelector("#key-status");
const licenseCodeInput = document.querySelector("#license-code");
const activateLicenseButton = document.querySelector("#activate-license");
const deactivateLicenseButton = document.querySelector("#deactivate-license");
const licenseStatusEl = document.querySelector("#license-status");
const installationIdEl = document.querySelector("#installation-id");
const copyInstallationIdButton = document.querySelector("#copy-installation-id");
let successfulTestToken = "";

function setStatus(message, isError = false) {
  statusEl.textContent = message;
  statusEl.classList.toggle("error", isError);
}

function setKeyStatus(message, isError = false) {
  keyStatusEl.textContent = message;
  keyStatusEl.classList.toggle("error", isError);
}

function setLicenseStatus(message, isError = false) {
  licenseStatusEl.textContent = message;
  licenseStatusEl.classList.toggle("error", isError);
}

function showLicenseState(result) {
  if (result?.installationId) installationIdEl.textContent = result.installationId;
  deactivateLicenseButton.disabled = !result?.valid;
  if (result?.valid) {
    const used = result.deviceSlotsUsed ?? "?";
    const limit = result.deviceSlotsLimit ?? 2;
    setLicenseStatus(`已激活：当前占用 ${used}/${limit} 个设备名额。`, false);
  } else if (!result?.configured) {
    setLicenseStatus("授权服务尚未配置，请联系软件卖家。", true);
  } else {
    setLicenseStatus(result?.error || "此浏览器尚未激活。", Boolean(result?.ok === false));
  }
}

async function checkLicenseStatus() {
  try {
    const result = await chrome.runtime.sendMessage({ type: "wtx-license-status" });
    showLicenseState(result);
  } catch (error) {
    setLicenseStatus(error?.message || "无法连接授权服务。", true);
  }
}

async function activateLicense() {
  const licenseKey = licenseCodeInput.value.trim();
  if (!licenseKey) {
    setLicenseStatus("请输入购买后收到的激活码。", true);
    return;
  }
  activateLicenseButton.disabled = true;
  setLicenseStatus("正在激活此浏览器…", false);
  try {
    const result = await chrome.runtime.sendMessage({ type: "wtx-license-activate", licenseKey });
    showLicenseState(result);
    if (result?.valid) licenseCodeInput.value = "";
    else if (result?.error) setLicenseStatus(result.error, true);
  } catch (error) {
    setLicenseStatus(error?.message || "激活失败，请重试。", true);
  } finally {
    activateLicenseButton.disabled = false;
  }
}

async function deactivateLicense() {
  if (!window.confirm("退出此浏览器授权？已绑定的设备名额仍保留；在同一浏览器重新激活时可以继续使用。")) return;
  deactivateLicenseButton.disabled = true;
  setLicenseStatus("正在停用…", false);
  try {
    const result = await chrome.runtime.sendMessage({ type: "wtx-license-deactivate" });
    if (result?.ok) {
      showLicenseState({ ...result, valid: false, configured: true, error: "已退出此浏览器授权；该安装位仍绑定到此浏览器。" });
    } else {
      setLicenseStatus(result?.error || "停用失败，请重试。", true);
      deactivateLicenseButton.disabled = false;
    }
  } catch (error) {
    setLicenseStatus(error?.message || "停用失败，请重试。", true);
    deactivateLicenseButton.disabled = false;
  }
}

function updateProviderUI() {
  const isCloud = providerInput.value === "deepseek";
  if (!isCloud && incomingTargetInput.value !== "zh") incomingTargetInput.value = "zh";
  if (!isCloud && !["auto", "es"].includes(outgoingTargetInput.value)) outgoingTargetInput.value = "auto";
  for (const option of incomingTargetInput.options) option.disabled = !isCloud && option.value !== "zh";
  for (const option of outgoingTargetInput.options) option.disabled = !isCloud && !["auto", "es"].includes(option.value);
  providerNote.textContent = isCloud
    ? "DeepSeek Flash 翻译 Agent 支持中、英、西、德、法、葡、阿、意、韩、日等语言，会结合会话上下文理解短句、口语和拼写错误。需要你自己的 API Key。"
    : "本机处理聊天文字；仅支持西班牙语↔中文。切换 DeepSeek Agent 可启用多语言。";
  cloudSetup.hidden = !isCloud;
}

async function checkCloudStatus() {
  try {
    const result = await chrome.runtime.sendMessage({ type: "wtx-native-status" });
    if (result?.ok && result.configured) {
      setKeyStatus("API Key 已保存到当前浏览器。", false);
      if (providerInput.value === "deepseek") setStatus("DeepSeek Flash 已就绪；客户聊天文字会发送到 DeepSeek。", false);
    } else if (result?.ok) {
      setKeyStatus("尚未保存 API Key。", false);
      if (providerInput.value === "deepseek") setStatus("请先输入 API Key，测试连接并保存。", true);
    } else {
      const error = result?.error || "无法读取 API Key 状态。";
      setKeyStatus(error, true);
      if (providerInput.value === "deepseek") setStatus(error, true);
    }
  } catch {
    const error = "无法读取 API Key 状态，请重新打开扩展弹窗。";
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
    setKeyStatus("连接成功。确认无误后点“保存”写入当前浏览器。", false);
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
  setKeyStatus("正在保存到当前浏览器…", false);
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
    setKeyStatus("API Key 已保存到当前浏览器。", false);
    await checkCloudStatus();
  } catch (error) {
    setKeyStatus(error?.message || "保存失败，请重新测试后再试。", true);
  } finally {
    testApiKeyButton.disabled = false;
    saveApiKeyButton.disabled = true;
  }
}

async function clearApiKey() {
  clearApiKeyButton.disabled = true;
  try {
    const result = await chrome.runtime.sendMessage({ type: "wtx-deepseek-clear-key" });
    if (!result?.ok) {
      setKeyStatus(result?.error || "删除 API Key 失败。", true);
      return;
    }
    successfulTestToken = "";
    apiKeyInput.value = "";
    saveApiKeyButton.disabled = true;
    setKeyStatus("已从当前浏览器删除 API Key。", false);
    await checkCloudStatus();
  } catch (error) {
    setKeyStatus(error?.message || "删除 API Key 失败。", true);
  } finally {
    clearApiKeyButton.disabled = false;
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
  await checkLicenseStatus();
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
  else setStatus("设置已保存。本机翻译只支持西班牙语↔中文，并要求 Chrome 138 或更新版本。", false);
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
clearApiKeyButton.addEventListener("click", () => clearApiKey());
activateLicenseButton.addEventListener("click", () => activateLicense());
deactivateLicenseButton.addEventListener("click", () => deactivateLicense());
copyInstallationIdButton.addEventListener("click", async () => {
  const installationId = installationIdEl.textContent.trim();
  if (!installationId || installationId === "读取中…") return;
  try {
    await navigator.clipboard.writeText(installationId);
    setLicenseStatus("本机安装编号已复制。", false);
  } catch {
    setLicenseStatus("复制失败，请手动选择本机安装编号。", true);
  }
});
