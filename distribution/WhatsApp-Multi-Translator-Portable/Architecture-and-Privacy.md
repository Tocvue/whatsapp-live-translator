# WhatsApp 多语言翻译助手 · 外发版说明

版本：1.0.0  
适用：Windows / macOS 桌面版 Chrome 或 Microsoft Edge

## 工作方式

扩展读取 WhatsApp Web 页面中的文字消息，在浏览器本机识别消息方向、过滤引用内容，并将需要翻译的正文连同最多 3 条近期文字上下文交给 DeepSeek Flash。译文以辅助卡片展示；翻译草稿先预览，替换或复制都不会自动发出消息。

外发版由 Manifest V3 扩展、WhatsApp 页面脚本、扩展后台 Service Worker、设置弹窗和 Chrome 本机西语↔中文翻译桥组成。DeepSeek 请求由 Service Worker 直接连接官方 HTTPS API，不使用 macOS 本机助手，所以同一扩展文件可以用于 Windows 和 Mac。

## API Key 和文字数据

- 本扩展不提供 DeepSeek API Key。每位使用者自行申请并承担自己的 API 用量。
- Key 在测试成功后保存在当前浏览器的扩展本机存储里，不写入浏览器同步设置，也不包含在 ZIP 中。卸载扩展或在设置里清除 Key 后，浏览器中的这份 Key 会被移除。
- 点击“测试连接”只发送 API Key 和固定测试提示，不发送聊天内容。
- 选择 DeepSeek 后，待翻译的客户消息、自己发出的消息或回复草稿，以及最多 3 条近期文字上下文会发送到 DeepSeek API。
- 插件不读取图片、语音、视频和文件内容，也不会代替用户发送 WhatsApp 消息。
- 浏览器扩展本机存储不是操作系统钥匙串。请勿在多人共用或不可信的浏览器配置文件中保存 API Key。

## 本机翻译

可选本机模式仅支持西班牙语↔中文，使用 Chrome 内置 Translator API，需要桌面 Chrome 138 或更新版本。外发版默认选择 DeepSeek，因此 Windows 的 Edge 用户可直接使用 DeepSeek 多语言翻译；本机模式是否可用取决于浏览器是否提供该 API。

## 来源与版本

本发行包沿用项目工作版的消息识别、翻译提示、安全长度限制和预览交互。发行版将 DeepSeek API 通路改为浏览器扩展 Service Worker 直接请求，并将 API Key 改存至浏览器本机扩展存储。DeepSeek 官方 API 文档：<https://api-docs.deepseek.com/api/create-chat-completion/>；更新记录：<https://api-docs.deepseek.com/updates/>。
