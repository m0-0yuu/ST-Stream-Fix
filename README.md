# ST Stream Fix Extension 1.0.0

SillyTavern 单人 Chat Completion 流式稳定性修复扩展（测试版）。不替换核心文件，不依赖服务端插件、外部服务、npm 安装或 API 密钥。以本次提供的新版酒馆原始源码为基准，重点针对 DeepSeek 等 Chat Completion 的 AI 帮答、正常回复和重新生成。

## 安装 / Installation

### 从旧核心补丁迁移（仅一次）

若已安装 ST Stream Fix 核心补丁 1.0 / 1.1，先备份现有 `public/script.js`、`public/scripts/openai.js`，关闭酒馆，使用此前 **1.1 修复包的 `original/public/` 中的两个文件** 恢复同版本原版。不要把旧版酒馆的原版文件覆盖到不同版本。重启酒馆并刷新网页。不要让核心补丁和扩展叠加运行。

### GitHub 安装（推荐）

1. 创建一个 GitHub 仓库，例如 `ST-Stream-Fix`，建议使用 public 仓库，方便酒馆拉取。
2. 解压本包，将 `manifest.json`、`index.js`、`runtime.js`、`transport.js` 上传到**仓库根目录**。建议同时上传 README.md 和 LICENSE；不要只上传压缩包。`package.json` 和 `tests/` 仅用于复跑开发测试，可不上传。
3. 复制自己的仓库 URL（例如 `https://github.com/你的用户名/ST-Stream-Fix`，此处为示例，并非已发布的链接）。在手机酒馆的扩展 → 安装扩展中粘贴地址，安装并刷新。以后在扩展管理中手动更新即可；仓库更新不要求覆盖酒馆核心文件。
4. 扩展设置中展开 **ST Stream Fix 1.0**，默认启用。只使用已经开启的原版流式模式，扩展不会改变你的 API 设置。

### 手动安装（备选）

把上述四个必需文件放在 `SillyTavern/data/<用户目录>/extensions/ST-Stream-Fix/`（常见用户目录为 `default-user`）；若选择为所有用户安装，可放至 `SillyTavern/public/scripts/extensions/third-party/ST-Stream-Fix/`。刷新页面，必要时重启服务器使新目录被发现。目录中必须直接存在 manifest.json。官方扩展文档：https://docs.sillytavern.app/for-contributors/writing-extensions/

## 功能

- **启用流式稳定性修复**（默认开）：只接管与当前流式处理器的 AbortSignal 对应的、同源 Chat Completion 生成 POST 请求。保持原始请求参数、SSE 解析器、消息处理和聊天保存函数；不拦截 `/api/chats/save`，不改保存次数、保存格式或界面正常解锁位置。
- **手动停止**：请求或 SSE 读取正在等待时，对原版处理器的 AbortSignal 作出响应；不等待网络确认取消。对已明确结束的读取释放 reader lock 和监听器。不增加任何自动超时、自动重试、后台轮询或固定冷却。若上游一直不发送数据也不结束，需手动停止。
- **快速连续点击保护**（默认开）：保护原版手动生成按钮（发送、AI 帮答、重新生成、继续）。仅在上一轮已经原版解锁、但最终收尾函数尚未返回时，将一次真实点击排队；收尾返回后执行。没有重叠时直接通过。新一轮实际开始可能仍需等待旧任务真实收尾，而不是人为延迟；不延迟原版按钮解锁。再次点击不会累积多轮。聊天切换、聊天编辑/删除/滑动、新任务启动、输入框内容变化、关闭开关或手动取消会取消排队。可在扩展面板中取消排队。此保护不拦截快捷键、斜杠命令、程序触发的生成、手势和回复切换箭头等未列出的入口，也不重写核心的全局变量。
- **诊断日志**（默认关）：仅在浏览器控制台记录状态、事件数量、任务序号和错误类型，不记录聊天正文、提示词、API 密钥、请求参数或响应正文。没有遥测，也不向第三方发送数据。

## 兼容范围与已知限制

- 基于提供的新版 `script.js`、`openai.js` 和 `sse-stream.js` 测试；manifest 的最低加载版本只是门槛，不代表所有版本都已验证。核心内部 API 在未来更新时可能发生变化。未识别的请求或不兼容的处理器走原版路径。扩展被禁用后新任务走原版，已接管的任务自然收尾；刷新页面彻底解除运行时钩子。
- 仅单人 Chat Completion 流式前台生成。群聊、quiet、dry-run、非流式、其他 API 不进行接管。工具调用、自动滑动/续写、其他扩展的生成回调未做完整集成验证。
- 浏览器扩展无法改写 ES module 中只读的 `streamingProcessor` 导入绑定，因此不能完全复制 1.1 核心补丁的任务归属隔离。本版依靠每个处理器独立的读取清理、旧实例 UI 归属检查，以及手动入口的条件排队来降低风险。未覆盖入口仍可能触发原版竞态。如果另一个扩展修改 fetch、processor 或生成流程，也可能发生冲突。
- 若挂起位置是模型无响应、请求准备、扩展回调、原版聊天保存或浏览器主线程，扩展无法保证修复。不强制解锁仍在运行的任务，不改变官方保存流程。原版自身已有的超时机制不作修改。
- 本版尚未通过完整 SillyTavern / iPhone Safari / PWA / 校园热点实机测试。建议先在测试聊天中验证。

## 验证与回退

1. 测试正常流式回复、连续 AI 帮答、连续重新生成；确认文字完整。
2. 生成到一半时手动停止，确认发送按钮恢复；刷新后检查正式聊天记录。
3. 如偶发连续点击进入排队，观察扩展状态，确认只执行一轮；如果不需要排队保护，可以关闭“快速连续点击保护”，但可能重新暴露原版任务竞态。
4. 出现问题，在扩展管理中禁用 ST Stream Fix 后刷新页面，即可回到原版；不需要再次改核心文件。

开发验证：Node.js 22 的 14 项自动化测试通过；另外使用原始 openai.js 的 sendOpenAIRequest 与原始 SSE 解析器完成了 3 项集成模拟（分段数据 / DONE、自然 EOF、主动取消）。浏览器自动化环境阻止了本地页面访问，未获得真实浏览器测试结果。`npm test` 可复跑随包提供的 14 项测试（不需要 npm install）；原始核心源码未随扩展分发。

## English summary

A frontend-only stability extension for single-character, streaming Chat Completion requests. Keeps native chat saving and UI unlock order, has no added timeout, and cleans up individual streams on explicit cancellation or completion. The optional overlap guard queues one genuine manual button click only while native finalization remains pending. It cannot provide the same full task isolation as a core patch. Restore any previous core patch before installation. Upload the four required JS/manifest files to your GitHub repository root, then install its URL in SillyTavern. No actual GitHub repository has been published by this package. Disable the extension and refresh to revert. Device testing is still required.
