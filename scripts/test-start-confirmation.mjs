import assert from "node:assert/strict";
import { isStartConfirmedText, isVideoReadyText } from "./doubao-video.mjs";

const good = "本次使用 **Seedance 2.0 Mini** 生成，预计等待 5 分钟。视频生成好后，我会主动发送给你。本次生成将消耗每日免费额度";
assert.equal(isStartConfirmedText(good), true);
assert.equal(isVideoReadyText(`${good}\n视频生成好了`), true);
assert.equal(isVideoReadyText("视频生成好了\nhttps://www.doubao.com/thread/abc123"), false);
assert.equal(isVideoReadyText(good), false);

for (const bad of [
  "视频生成 模型 Seedance 2.0 Mini 16:9 · 10s",
  "已提交生成，等待渲染",
  "开始生成视频",
  "本次使用 Seedance 2.0 Mini 生成",
]) {
  assert.equal(isStartConfirmedText(bad), false, bad);
}

console.log("start confirmation ok");
