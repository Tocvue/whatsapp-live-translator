# WhatsApp 多语言实时翻译

## 架构记录与便携发行版

- 架构、数据流和版本差异见 [`ARCHITECTURE.md`](ARCHITECTURE.md)。
- 面向 Windows/macOS Chrome/Edge 的外发便携版位于 [`distribution/WhatsApp-Multi-Translator-Portable/`](distribution/WhatsApp-Multi-Translator-Portable/)，压缩包中的使用教程不需要联网即可阅读。
- 外发版独立于本机工作版：直接从扩展后台请求 DeepSeek API，不依赖 macOS Native Messaging Host；每位使用者配置自己的 API Key。

Chrome 扩展，在 WhatsApp Web 中为客户消息显示译文，也会把自己发出的消息翻译成中文显示在聊天记录中；还可以把中文草稿翻译成客户使用的语言。草稿翻译先预览；替换草稿不会自动发送。

## 功能

- DeepSeek Flash（`deepseek-flash`）翻译 Agent：自动识别中文、英语、西班牙语、德语、法语、葡萄牙语、阿拉伯语、意大利语、韩语和日语。
- 可分别开启客户消息翻译和自己发出的消息翻译。自己的外语消息会自动显示中文译文，便于回看。
- 可把客户消息译成中文，或手动选择上述语言之一；英语和德语可双向翻译。
- 中文回复可自动匹配客户最近使用的语言。旧译文没有保存语言标记时，点击“翻译草稿”会识别最近一条客户文字消息，再按识别结果翻译；葡萄牙语自动选择巴西葡语，也可指定葡萄牙葡语。
- 本机模式只支持西班牙语↔中文，无需 API Key。
- 不处理媒体；引用消息不重复翻译，只翻译消息正文。
- 多段落和项目符号会合并为整条消息翻译，避免同一气泡只留下最后一小段译文。

## 在 Chrome 中安装

1. 解压扩展包。
2. 打开 `chrome://extensions`，启用“开发者模式”。
3. 选择“加载已解压的扩展程序”，选解压后的文件夹。
4. 将扩展固定到工具栏，打开弹窗选择翻译方式和目标语言。

## 配置 DeepSeek Agent（macOS + Google Chrome）

1. 在 `chrome://extensions` 打开扩展详情并复制扩展 ID。
2. 在扩展文件夹运行 `native-host/install.command`，输入该扩展 ID。安装器会把本机助手复制到用户的 `Library/Application Support/Tocvue/WhatsAppLiveTranslator`，并注册给 Chrome。
3. 打开扩展设置，在 DeepSeek API Key 栏粘贴密钥，点击“测试连接”；成功后点“保存”。密钥只保存到 macOS 钥匙串。
4. 在弹窗选择“DeepSeek Flash · 翻译 Agent”。

每位使用者都需要自己的 DeepSeek API Key 和本机助手配置。当前安装助手仅面向 macOS Google Chrome；其他系统需单独提供原生消息助手。不要把 API Key 放进扩展包或发给买家。

## 隐私和数据

- 本机模式的聊天文字在浏览器本机翻译。
- 选择 DeepSeek 后，开启的自动翻译会把相应的客户消息或自己发出的消息正文，以及最多 3 条近期文字上下文发送到 DeepSeek API，用于理解语境和生成译文。旧译文没有语言标记时，用户点击翻译草稿后，最近一条客户文字消息及最多 3 条上下文会用于语言识别。扩展不读取图片、语音或文件。
- 扩展包不包含 API Key。密钥从设置页经本机消息助手写入 macOS 钥匙串，不进入 Chrome 同步存储；API 用量按使用者自己的 DeepSeek 账户计算。
- 原文和译文不会自动发给客户。用户需要检查预览，并自行发送 WhatsApp 消息。

## WhatsApp 草稿替换

优先通过 WhatsApp 编辑器的粘贴处理器替换，并核对编辑器内部文本。如果当前 WhatsApp 版本拒绝脚本替换，扩展会复制译文、选中原草稿，并提示使用 `⌘V`（Windows/Linux 使用 `Ctrl+V`）；不会报告虚假的替换成功。
