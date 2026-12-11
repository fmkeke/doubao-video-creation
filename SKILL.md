---
name: doubao-video-creation
description: 豆包图生视频的父节点协议：父节点为每条任务各派发一个 worker，回收 shareLink；禁止父节点直接操作浏览器或管理会话。当用户发来视频提示词和参考图时使用。
---

## HARD GATE — 父节点只派发，不操作浏览器

收到用户视频请求的代理就是父节点。父节点必须停在这里，不得读取或执行下面的 worker playbook。父节点不得调用 `getIab`、浏览器工具、`node_repl`、`scripts/doubao-video.mjs`，不得打开标签页、创建会话、重试、检查页面状态，也不得改入口、模型、画幅、时长或提示词。

父节点只允许做四件事：

1. 把用户请求整理成任务数组 `{ name, images, prompt, conversationUrl? }`，提示词原样保留；已知旧会话必须带上 `conversationUrl`。
2. 每条任务各调用一次 `spawn_agent`；3 条任务就是 3 个 worker，可以并行：
   - `task_name`: `doubao_video_worker_1`、`doubao_video_worker_2`……
   - `agent_type`: `worker`
   - `message`: 写明本文件绝对路径、这一条任务的 JSON（含 `conversationUrl`），并要求 worker 只执行 `<!-- WORKER_PLAYBOOK_START -->` 之后的内容；优先复用旧会话；失败只在原标签继续；最终只返回 `[{ name, status, shareLink, error }]`。
3. 调用 `wait_agent` 等待全部 worker 返回。
4. 汇总每个 worker 返回的 `name`、`status`、`shareLink`、`error`，原样交给用户。

One worker per task.
Reuse existing conversation.

父节点禁止：

- 每个任务或每次重试新开会话、标签页、线程。
- 父节点自行重试、改流程、换入口或判断页面状态。
- worker 失败后父节点接管浏览器执行。
- 没有 `shareLink` 时编造链接或说“已生成”。

如果 `spawn_agent` / `wait_agent` 不可用，返回 `BLOCKED` 并停止。Never fall back to executing the browser flow yourself.

| 规则 | 执行方式 |
| --- | --- |
| 父节点不得操作浏览器 | 本 HARD GATE + `scripts/assert-parent-contract.mjs` |
| 每条任务各派发一个 worker | 派发步骤 2 |
| 重试不新建会话 | worker 拥有浏览器和标签页 |
| 父节点只回传链接 | 输出步骤 4 |
| 只有固定确认句才算开始 | `START_CONFIRM_PATTERN` + `scripts/test-start-confirmation.mjs` |
| 分享链接不算完成 | `isVideoReadyText` + 同一测试文件 |
| 交付链接只用会话级分享 | `isSessionShareButton` + `scripts/test-share-source.mjs` |
| 旧会话必须复用 | 任务里的 `conversationUrl` + worker 复用规则 |

<!-- WORKER_PLAYBOOK_START -->

# 豆包图生视频 Worker Playbook（仅 worker 执行）

> 本节只由 `doubao_video_worker_*` 执行。Worker 独占浏览器和会话；不要再次委派。

一个 worker 只接收并执行一条任务；不要合并任务，批量调度由父节点负责。

如果任务带有 `conversationUrl`，或当前浏览器/最近列表里已有同名会话，必须复用该旧会话；禁止新建对话。只有确实找不到旧会话时才允许新建。

Worker 拥有浏览器和会话；每个任务一个标签页，重试只在原标签，禁止新建会话或线程。

一次请求 = 一组参考图 + 一段提示词 = 一条视频。图片按顺序上传：第 1 张角色图，后面按等级顺序跟场景图（本项目是角色图 + 8 张花店等级图）。用户一次发多条提示词时，逐条各生成一条，互不合并、不改写提示词。

固定参数：对话输入框下方「视频生成」技能、模型 Seedance 2.0 Mini、16:9、10s。用户另行指定时才改。

多条任务并行提交：每条发送后立刻在新标签开下一条，不要等上一条生成完；全部提交后再统一等结果、收链接。

## 批量任务

用户一次给多条任务时，必须把所有任务放进同一个 `tasks` 数组，只调用一次 `runVideoTasks`。不要一条任务调用一次，也不要等第一条生成完再提交第二条。

- 每条任务都有自己的 `name`、`images`、`prompt`，互不合并、不改写。
- 模块按顺序提交，每条提交完立刻切下一条；全部提交完成后并行等待结果。
- 单条任务失败不会阻塞其他任务，最后按 `index`、`name` 汇总。
- 返回 `pending` 的任务用同一个 `tab` 调 `finishVideoTask`，不要重新上传。

## 固定入口

固定流程全部封装在 `scripts/doubao-video.mjs`。每轮只改变 `images` 和 `prompt`；不要截图、不要找按钮、不要手写 DOM 查询，也不要重新描述旧流程。

入口是 `https://www.doubao.com/chat/` 输入框下方的「视频生成」技能按钮。点击后必须确认输入框左侧出现「视频生成」技能 chip，模型显示 `Seedance 2.0 Mini`，画幅显示 `自动 · 10s` 或 `16:9 · 10s`。chip 出现后还要等「模型」和画幅按钮实际可读，不能只凭 chip 判断已进入视频模式。不要使用 `/chat/create-image` 里的「图像 / 视频」标签，那条路径会退回普通聊天，不会真正生成视频。

切换后出现 chip、模型和画幅，只代表进入视频模式，不代表开始生成。真正开始的唯一标志是页面出现：

`本次使用 Seedance 2.0 Mini 生成，预计等待 5 分钟。视频生成好后，我会主动发送给你。本次生成将消耗每日免费额度`

Markdown 加粗可忽略。没有这句话就不能判定开始，不能报“已提交”，直接按 `START_NOT_CONFIRMED` 返回。

```js
import { pathToFileURL } from "node:url";

const skillRoot = "<doubao-video-creation 技能目录绝对路径>";
const flow = await import(pathToFileURL(`${skillRoot}/scripts/doubao-video.mjs`).href);
const iab = await flow.getIab();

const tasks = [
  {
    name: "任务A",
    images: [
      "C:/绝对路径/角色图.png",
      "C:/绝对路径/1级.png",
      "C:/绝对路径/2级.png"
    ],
    prompt: "完整提示词，不改写"
  },
  {
    name: "任务B",
    images: [
      "C:/绝对路径/角色图2.png",
      "C:/绝对路径/场景图.png"
    ],
    prompt: "第二条完整提示词，不改写"
  }
];

const results = await flow.runVideoTasks(iab, tasks, { timeoutMs: 150000 });
nodeRepl.write(JSON.stringify(
  results.map(({ index, name, status, route, shareLink, shareError, error }) => ({
    index, name, status, route, shareLink, shareError, error
  })),
  null,
  2
));
```

`skillRoot` 必须替换成该技能在目标机器上的实际目录；仓库中已包含 `scripts/doubao-video.mjs`。

`runVideoTasks` 会先把所有任务提交完，再并行等结果。每条任务要做到确认语发送后豆包真正进入生成（页面出现“本次使用 Seedance 2.0 Mini 生成”或“视频生成好了”）才切下一条；不要等成片。返回 `pending` 时，用结果里的 `tab` 再调用 `finishVideoTask(tab, { timeoutMs: 360000 })`，不要重开页面或重新上传。
单次 `js` 调用最多 300 秒，所以 `timeoutMs` 别超过 180000；等不完就按 `pending` 的 `tab` 分块继续等。

单条任务也可以直接调用：

```js
const task = { images: ["C:/绝对路径/角色图.png"], prompt: "完整提示词" };
const result = await flow.runVideoTasks(iab, [task], { timeoutMs: 360000 });
```

## 模块负责的内容

- 新标签打开 `/chat/`，点击「视频生成」技能按钮，并校验「视频生成」chip 已挂载。
- 核对 `Seedance 2.0 Mini`、强制选择 `16:9 · 10s`。
- 一次上传全部参考图，数组顺序就是上传顺序：角色图在前，等级图按 1→8 排。
- 用剪贴板粘贴长提示词，只粘贴一次，不校验、不重贴。
- 发送流程封装在 `submitVideoTask(tab, task, options)`：选技能、核参数、传图、填词、发送、确认分支都在同一个标签页完成。
- 发送后自动识别「直接生成」或「参数确认」两条分支；出现参数确认时，先等助手消息停止流式输出，再固定只回复 `别废话,按照我的要求生成视频`，不解释、不改写、不重发完整提示词。确认语发送前必须重新确保「视频生成」chip 仍挂载、模型和画幅正确；确认语发送后必须再次等到 `本次使用 Seedance 2.0 Mini 生成` 或 `视频生成好了`，否则按 `START_NOT_CONFIRMED` 处理，不能把页面上的「生成视频：…」建议当成启动成功。
- 重试复用同一个标签页和同一个会话，不因为一次失败重新开标签或新建会话；只有标签页本身不可用时才重新打开。
- 等待 `视频生成好了`，点击「分享链接」并从内置浏览器剪贴板读取链接；多条任务必须串行读取，避免并发剪贴板拿到同一条链接。
- 批量提交时逐条 `markHandoff()`，完成交付时逐条 `markDeliverable()`。

## 前置检查

- 用内置浏览器（iab）。`getIab()` 会自动连接，不需要手动找 browser-client 版本。
- 未登录时模块返回 `LOGIN_REQUIRED`。此时不要反复重试，直接把已打开的 AI 创作页交给用户登录。
- 参考图可直接用临时目录里的剪贴板图片，但必须是绝对路径。
- 提示词原样传入，不在 skill 里改写；模块只剥掉 CSV 外层引号。

## 失败处理

- 错误码 `EMPTY_TASKS`、`IMAGE_NOT_FOUND`、`FILE_CHOOSER_TIMEOUT`、`EDITOR_NOT_READY`、`MODEL_MISMATCH`、`FORMAT_MISMATCH`、`UPLOAD_INCOMPLETE`、`VIDEO_MODE_REJECTED`、`START_NOT_CONFIRMED`、`SHARE_LINK_MISSING` 会直接返回，按错误信息处理。`VIDEO_MODE_REJECTED` 表示页面已经挂上「视频生成」技能，但豆包仍按普通聊天回复“不能直接生成视频”，这时不要再改写提示词，先检查当前登录账号是否具备该视频模型入口。`START_NOT_CONFIRMED` 表示确认语发送后仍未进入 Seedance，常见原因是确认语发得太早或模型/画幅没有真正加载。
- `SESSION_SHARE_UNAVAILABLE` 表示页面没有找到会话级分享按钮；不要改找视频卡片级分享。
- `pending` / `rejected` 会附带 `diagnostics`：技能 chip 是否还在、当前模型、画幅、页面尾部文案和页面内 video 数量。先按这些证据判断是参数丢失、账号拒绝还是页面改版，不要盲目新建会话重试。
- 提交阶段默认自动重试 2 次（`attempts` 可调），每次新开标签页；登录、图片、提示词这类致命错误不重试。
- `finishVideoTask` 识别到豆包回“无法/不能直接生成”会立刻返回 `status: "rejected"`，不要再等 6 分钟。遇到 `rejected` 用 `startVideoTask` 新标签重提，不要在原对话里追问。
- 页面改版导致失败时，只改 `scripts/doubao-video.mjs` 里的固定选择器和函数；不要在单次任务里临时写 DOM 查找。
- 不要用 `document.querySelectorAll("video")` 判断完成，结果页经常没有可直接计数的 video。
- 豆包发送后会在消息末尾自动补 `，16:9，10s，720p`，属正常，不要改提示词。
- 页面偶发「下载电脑版」浮层，不影响模块流程，忽略即可。

## 交付

`ready` 必须同时满足三件事：确认句存在、页面出现“视频生成好了”、从会话级分享按钮 `thread_share_btn_right_side` 读到了分享链接。不要选择视频卡片级分享；没有会话级分享按钮或读不到链接时返回 `share_unavailable`。

- 分享链接由模块读取，形如 `https://www.doubao.com/thread/AbCdEf123`，不要再调用 `Get-Clipboard`。
- 需要下载成品时，再人工悬停视频并点左下角下载图标；分享链接交付不需要点下载。
- 模块返回 `shareLink` 后直接给用户；批量结果要逐条核对链接不能复用同一条，同时保留对话标签页作为可打开的结果。

## 运行超时

- `node_repl` 的 `js` 调用实际最多 300 秒，传更大值也会被截断。等待出片用 `timeoutMs: 180000`，返回 `pending` 就用同一个 `tab` 再调一次。
- 模块内部单次等待不超过 60 秒；`timeoutMs` 到期返回 `pending`，用同一个 `tab` 继续调用即可。

## 自检

- 改完参数流程先用 `dryRun: true` 跑一条：不发送、不消耗额度，只回 `model` 和 `format`，正常应约 10 秒返回 `模型 Seedance 2.0 Mini` 与 `16:9 · 10s`。
- 时长在页面是 4–15 秒滑杆，不是按钮；模块用 `[role="slider"]` 按方向键调到 10 秒，选 16:9 后默认会掉到 9 秒。
