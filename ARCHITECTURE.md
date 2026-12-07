# WhatsApp 多语言翻译插件：架构与产品思路

更新日期：2026-09-24  
现用工作版：`0.2.13`  
外发便携版：`1.0.0`

## 产品目标

把 WhatsApp Web 中的跨语言客户沟通整理成一个轻量翻译 Agent：自动理解当前客户正在使用的语言和最近对话，把收到、发出或准备发送的文字翻译出来，同时让用户保留发送决定权。重点是译文贴合 B2B 外贸沟通语境，尽量保留产品型号、数量、价格、币种、单位和贸易条款。

它只辅助阅读和起草，不代替用户发送消息。

## 组成部分

| 部件 | 文件 | 职责 |
| --- | --- | --- |
| Chrome 扩展清单 | `manifest.json` | 定义 MV3 扩展、WhatsApp Web 页面匹配、弹窗、权限和后台 Service Worker。 |
| WhatsApp 页面脚本 | `content.js` | 识别消息气泡、消息方向和引用区域；跳过引用正文；收集少量近期文字上下文；插入译文；识别客户语言；预览回复翻译。 |
| 页面本机翻译桥 | `translator-bridge.js` | 调用 Chrome 内置 Translator API，提供西班牙语↔中文本机翻译。语言包由 Chrome 管理，首次准备需要用户在页面点击。 |
| 样式 | `styles.css` | 聊天消息译文、状态和草稿预览的页面样式。 |
| 扩展后台 | `service-worker.js` | 接收扩展内部请求，验证调用来源和文本长度，连接翻译服务并返回结果。 |
| 设置弹窗 | `popup.html`、`popup.js`、`popup.css` | 管理自动翻译开关、翻译方向、语言、DeepSeek API Key 测试与保存，并说明数据流。 |
| macOS 本机助手（工作版） | `native-host/host.py`、`native-host/install_host.py` | 通过 Chrome Native Messaging 连接 DeepSeek；用 macOS Keychain 保存 API Key。工作版 DeepSeek 路径只支持 macOS Google Chrome。 |

## 主要工作流程

### 客户发来消息

1. `content.js` 从 WhatsApp Web 的文字消息节点抽取正文和方向。
2. 引用消息中的原文不重复提取为当前消息正文；只翻译客户新发的正文。
3. 插件收集最近最多 3 条文字消息作为有限上下文，帮助模型理解短句、口语、拼写错误和商务术语。
4. 用户选择本机翻译时，西班牙语↔中文通过页面桥调用 Chrome Translator；选择 DeepSeek 时，文本和上下文交给翻译 Agent。
5. 译文作为独立的辅助卡片显示在原始聊天消息旁边，不覆盖 WhatsApp 原文。

### 自己发出的消息

1. 自动翻译开关控制自己发出的外语消息是否显示中文译文，方便日后回看聊天记录。
2. 收到的客户语言识别结果会保存在当前页面消息节点；草稿自动匹配时优先使用最近客户消息已识别的语言。
3. 若历史消息没有语言标记，插件可将最近一条客户文字消息和有限上下文发给 DeepSeek 识别语言。
4. 用户输入中文后可点“翻译草稿”。插件展示翻译预览，用户可选择替换输入框或复制译文；不会自动发送。

### 重要约束

- 不读取图片、语音、视频或文件内容。
- 每条翻译正文上限 2400 字；上下文上限 1200 字，提交模型前只带最多 900 字上下文。
- 译文不应改变型号、数量、价格、币种、单位、日期或贸易条款。
- 输出语言支持中文、英语、西班牙语、法语、德语、巴西葡萄牙语、葡萄牙葡萄牙语、阿拉伯语、意大利语、韩语和日语。
- 本机 Translator 模式仅支持西班牙语↔中文，并需要桌面 Chrome 138+ 的 Translator API。

## 两种版本的 API 架构

### 现用工作版 `0.2.13`

`content.js → service-worker.js → Native Messaging → native-host/host.py → DeepSeek API`

- API Key 经本机助手写入 macOS Keychain，不放入 Chrome 同步设置。
- 安装时需要按扩展 ID 注册本机 Native Messaging Host。
- 这种方式适合当前 Mac 上的个人工作环境；由于宿主程序调用 Keychain，不能直接复制到 Windows。

### 外发便携版 `1.0.0`

`content.js → service-worker.js → DeepSeek API`

- 外发副本移除 `nativeMessaging` 权限及 `native-host/` 程序。
- 扩展 Manifest 为 `https://api.deepseek.com/*` 声明主机访问权限，后台 Service Worker 直接向 DeepSeek 发送 HTTPS 请求。
- 一个包可以给 macOS 或 Windows 用户加载到桌面版 Chrome 或 Microsoft Edge；区别只在浏览器安装入口，不需要按操作系统拆成两个包。
- DeepSeek API Key 由每位用户自行申请、测试并保存在该浏览器的 `chrome.storage.local` 中；不会放入扩展包或浏览器同步设置。此存储便于本机扩展读取，但不是操作系统钥匙串。
- API 调用固定使用 DeepSeek 官方 Chat Completions 接口和 `deepseek-flash` 模型。模型名称或服务策略调整时，需要发布新版。

## 数据与隐私边界

- 选择 DeepSeek 模式时，自动翻译会将对应的消息正文和最多 3 条近期文字上下文发送到 DeepSeek API。手动点击翻译草稿也会发送草稿以及识别回复语言所需的客户文字上下文。
- 连接测试只向 DeepSeek 发送用户刚输入的 Key 和固定测试提示，不发送 WhatsApp 聊天内容。
- 扩展不会主动上传或保存 WhatsApp 聊天记录；设置项通过浏览器扩展存储保存。
- API 用量计入用户自己的 DeepSeek 账户。安装者应能看懂设置页的数据说明，并自行决定是否将某段业务文字交给云端翻译。
- API Key 不得写入源码、压缩包、截图、教程示例或发行说明。

## 外发包结构

`distribution/WhatsApp-Multi-Translator-Portable/` 是独立发行目录，包含扩展加载目录、离线 HTML 使用教程及架构/隐私说明。压缩包里的 `extension/manifest.json` 是“加载已解压的扩展程序”应选择的文件夹。原工作版没有被这次发行副本替换。

## 后续维护建议

1. 修改核心聊天提取、消息方向、引用跳过或译文卡片时，先在工作版改动，再挑选需要的文件同步到外发副本。
2. 两个版本的 API 调用通路不同：工作版通过本机助手；外发版直接由 Service Worker 调用 API。Key 保存方式与权限也不同，发布时不要把两套设置文案或 host 配置混在一起。
3. 发行前提升外发版 `manifest.json` 的版本号，更新教程中的版本号，再重新生成 ZIP。
4. 始终确认发行目录中没有 `native-host/`、`host-config.json`、API Key、个人聊天记录或临时调试文件。
