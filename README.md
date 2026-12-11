# doubao-video-creation

一个用于 Codex 的豆包图生视频技能：按「一个任务一个 worker」的方式提交参考图和提示词，等待出片后回收豆包会话级分享链接。

## 功能

- 一条任务由一组参考图和一段提示词组成，提示词原样提交，不改写。
- 固定使用豆包「视频生成」、Seedance 2.0 Mini、16:9、10 秒。
- 父节点只负责任务拆分、派发 worker、汇总结果，不直接操作浏览器。
- 每个 worker 独占自己的浏览器标签页和豆包会话，失败时只在原标签重试。
- 多条任务可以先全部提交，再并行等待结果。
- 出片后读取会话级分享链接并返回给调用方。

## 前置条件

- Codex 桌面端，并具备内置浏览器 `iab`。
- 已登录豆包账号，且账号有 Seedance 2.0 Mini 视频生成入口。
- 运行脚本测试时需要 Node.js 22 或更高版本。
- 脚本会自动在 `$CODEX_HOME/plugins/cache/openai-bundled/browser` 和 `~/.codex/plugins/cache/openai-bundled/browser` 查找内置浏览器；非标准安装可用 `CODEX_BROWSER_CACHE` 指向实际的 `browser` 目录。

## 安装

把整个 `doubao-video-creation` 目录放到 Codex 的 skills 目录中。常见位置包括：

```text
~/.codex/skills/doubao-video-creation
```

或当前环境使用的技能库目录：

```text
~/.config/magpie/library/skills/doubao-video-creation
```

重启或用 Codex 重新加载技能后，通过 `$doubao-video-creation` 调用。

## 使用

1. 准备参考图和完整视频提示词。
2. 在 Codex 中调用 `$doubao-video-creation`。
3. 父节点为每条任务派发一个 `doubao_video_worker_*`。
4. worker 在豆包页面完成上传、提交、等待出片，并读取会话级分享链接。
5. 父节点汇总每条任务的名称、状态和分享链接。

多条任务会分别生成，不合并提示词，也不共用同一条分享链接。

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

- 豆包页面结构变化时，只需要更新 `scripts/doubao-video.mjs` 中的固定选择器与流程函数，不要在单次任务里临时写 DOM 查找。
- 仓库不包含豆包账号、密码、Cookie 或访问令牌。
- 分享链接是可访问的豆包会话地址；发布或转交前请自行确认其中没有不希望公开的内容。
