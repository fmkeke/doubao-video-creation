import assert from "node:assert/strict";
import { isSessionShareButton, isSessionShareTestId } from "./doubao-video.mjs";

assert.equal(isSessionShareTestId("thread_share_btn_right_side"), true);
assert.equal(isSessionShareTestId("video_share_btn_right_side"), false);
assert.equal(isSessionShareTestId(null), false);

assert.equal(isSessionShareButton({ visible: true, testId: "thread_share_btn_right_side" }), true);
assert.equal(isSessionShareButton({ visible: true, testId: "video_share_btn_right_side" }), false);
assert.equal(isSessionShareButton({ visible: false, testId: "thread_share_btn_right_side" }), false);
assert.equal(isSessionShareButton(null), false);

console.log("share source ok");
