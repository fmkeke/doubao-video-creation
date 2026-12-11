# doubao-video-creation

面向 Codex 的豆包图生视频技能。你提供参考图和完整提示词，Codex 会按「一个任务一个 worker」的方式在豆包网页提交生成请求，等待出片，并返回豆包会话级分享链接。

> 这是 Codex skill，不是独立的视频生成程序。Node.js 只是脚本运行环境，真正的视频生成由已登录的豆包网页完成。

## 适合什么场景

- 用角色图、场景图制作 10 秒图生视频。
- 一次提交多条提示词，每条任务独立生成，互不合并。
- 希望 Codex 自动调度浏览器，但主线程不直接操作页面。
- 需要批量拿回豆包会话级分享链接。

## 工作方式

- 一条任务由一组参考图和一段提示词组成，提示词原样提交，不改写。
- 固定使用豆包「视频生成」、Seedance 2.0 Mini、16:9、10 秒。
- 父节点只负责任务拆分、派发 worker、汇总结果，不直接操作浏览器。
- 每个 worker 独占自己的浏览器标签页和豆包会话，失败时只在原标签重试。
- 多条任务可以先全部提交，再并行等待结果。
- 出片后读取会话级分享链接并返回给调用方。

## 使用前提

- Codex 桌面端，并具备内置浏览器 `iab`。
- 已登录豆包账号，且账号有 Seedance 2.0 Mini 视频生成入口。
- 手工运行脚本测试时需要 Node.js 22 或更高版本；在 Codex 内调用技能不需要执行 `npm install`。
- GitHub CLI 只在发布仓库时需要，普通使用不需要。
- 脚本会自动在 `$CODEX_HOME/plugins/cache/openai-bundled/browser` 和 `~/.codex/plugins/cache/openai-bundled/browser` 查找内置浏览器；非标准安装可用 `CODEX_BROWSER_CACHE` 指向实际的 `browser` 目录。

## 安装到 Codex

### 方式一：Git clone

```powershell
git clone https://github.com/fmkeke/doubao-video-creation.git "$HOME/.codex/skills/doubao-video-creation"
```

如果当前 Codex 使用 Magpie 技能库，也可以放到：

```text
~/.config/magpie/library/skills/doubao-video-creation
```

### 方式二：下载 ZIP

从 GitHub 下载仓库 ZIP，解压后把完整的 `doubao-video-creation` 目录放进 Codex 的 skills 目录。不要只复制 `SKILL.md`，`scripts/` 和 `agents/` 也需要一起保留。

### 确认加载

重启 Codex 或重新加载技能。在 Codex 输入 `$` 时，应能看到 `doubao-video-creation`。

## 在 Codex 中调用

### 单条视频

在 Codex 中输入：

```text
$doubao-video-creation

生成一条 10 秒图生视频。
任务名：松鼠
参考图：C:/images/squirrel.png
提示词：
<把完整提示词原样粘贴到这里>
```

参考图也可以直接作为附件发送。图片路径必须是目标机器上真实存在的绝对路径。

### 多条视频

```text
$doubao-video-creation

分别生成下面三条视频，一条任务一组参考图，不要合并任务，不要改写提示词。

1. 任务名：松鼠
参考图：C:/images/squirrel.png
提示词：<完整提示词>

2. 任务名：狻猊
参考图：C:/images/suanni.png
提示词：<完整提示词>

3. 任务名：饕餮
参考图：C:/images/taotie.png
提示词：<完整提示词>
```

### 建议提供的信息

- 任务名：方便区分多条任务。
- 参考图：附件或绝对路径；多张图按希望上传的顺序排列。
- 提示词：完整原文，技能不会改写。
- 旧会话链接：如果要继续已有豆包会话，请一并提供，worker 会优先复用。

## 返回结果

每条任务返回任务名、状态、会话级分享链接和错误信息，例如：

```json
[
  {
    "name": "松鼠",
    "status": "ready",
    "shareLink": "https://www.doubao.com/thread/xxxx",
    "error": ""
  }
]
```

- `ready`：已出片，并读到了会话级分享链接。
- `pending`：仍在生成，worker 会继续等待同一个标签页。
- `rejected`、`start_failed`、`finish_failed`：对应提交或生成失败。
- `share_unavailable`：视频已出片，但没有读到会话级分享链接。

## 默认生成参数

- 入口：豆包「视频生成」技能
- 模型：Seedance 2.0 Mini
- 画幅：16:9
- 时长：10 秒
- 交付：豆包会话级分享链接

## 常见错误

| 错误 | 含义与处理 |
| --- | --- |
| `LOGIN_REQUIRED` | 豆包未登录，先在打开的页面完成登录。 |
| `VIDEO_MODE_REJECTED` | 账号没有正确进入视频模式，先确认账号是否具备该视频模型入口。 |
| `START_NOT_CONFIRMED` | 确认语发送后没有进入 Seedance 生成，检查模型和画幅是否加载完成。 |
| `MODEL_MISMATCH` / `FORMAT_MISMATCH` | 模型或 16:9、10 秒参数不正确。 |
| `IMAGE_NOT_FOUND` | 参考图路径不存在。 |
| `SESSION_SHARE_UNAVAILABLE` | 页面没有找到会话级分享按钮。 |

## 目录

```text
.
├── SKILL.md
├── agents/
│   └── openai.yaml
└── scripts/
    ├── assert-parent-contract.mjs
    ├── doubao-fixed-flow.mjs
    ├── doubao-video.mjs
    ├── test-share-source.mjs
    └── test-start-confirmation.mjs
```

## 测试

```powershell
node .\scripts\test-share-source.mjs
node .\scripts\test-start-confirmation.mjs
node .\scripts\assert-parent-contract.mjs --self-test
```

## 说明

- 不要把 `doubao-video.mjs` 当普通 Node 应用直接运行；它依赖 Codex 的内置浏览器运行时。
- 豆包页面结构变化时，只需要更新 `scripts/doubao-video.mjs` 中的固定选择器与流程函数，不要在单次任务里临时写 DOM 查找。
- 仓库不包含豆包账号、密码、Cookie 或访问令牌。
- 分享链接是可访问的豆包会话地址；发布或转交前请自行确认其中没有不希望公开的内容。
