import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const DOUBAO_CREATE_URL = "https://www.doubao.com/chat/";
export const DEFAULT_MODEL = "Seedance 2.0 Mini";
export const DEFAULT_RATIO = "16:9";
export const DEFAULT_DURATION = "10s";
export const DURATION_SECONDS = 10;
export const CONFIRM_TEXT = "别废话,按照我的要求生成视频";

const SHARE_LINK_PATTERN = /^https:\/\/www\.doubao\.com\/thread\/[A-Za-z0-9]+$/;
const REJECT_PATTERN = /(无法直接|不能直接|没办法直接|没有直接生成视频|不支持直接生成视频|无法按照[^。]{0,40}生成[^。]{0,10}视频)/;
const START_CONFIRM_PATTERN = /本次使用[\s\S]{0,80}?Seedance\s*2\.0\s*Mini[\s\S]{0,200}?预计等待\s*5\s*分钟[\s\S]{0,200}?每日免费额度/;
const SESSION_SHARE_TESTID = "thread_share_btn_right_side";
const RATIO_BUTTON_PATTERN = /^(自动|3:4|4:3|9:16|16:9|1:1|21:9)\s*·\s*\d+s$/;
const BROWSER_CACHE_DIRS = [...new Set([
  process.env.CODEX_BROWSER_CACHE,
  process.env.CODEX_HOME
    ? join(process.env.CODEX_HOME, "plugins", "cache", "openai-bundled", "browser")
    : null,
  join(homedir(), ".codex", "plugins", "cache", "openai-bundled", "browser"),
].filter(Boolean))];

let iabPromise;
let shareLinkQueue = Promise.resolve();

export class DoubaoError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "DoubaoError";
    this.code = code;
  }
}

export async function getIab() {
  if (!iabPromise) iabPromise = connectIab();
  return iabPromise;
}

async function connectIab() {
  let lastError;
  for (const browserCache of BROWSER_CACHE_DIRS) {
    let entries;
    try {
      entries = await readdir(browserCache, { withFileTypes: true });
    } catch (error) {
      lastError = error;
      continue;
    }
    const versions = entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
      .reverse();

    for (const version of versions) {
      const scriptPath = join(browserCache, version, "scripts", "browser-client.mjs");
      try {
        if (!(await stat(scriptPath)).isFile()) continue;
        const { setupBrowserRuntime } = await import(pathToFileURL(scriptPath).href);
        const agent = await setupBrowserRuntime();
        const iab = await agent.browsers.get("iab");
        if (!iab) throw new Error("内置浏览器不可用");
        return iab;
      } catch (error) {
        lastError = error;
      }
    }
  }

  throw new DoubaoError("BROWSER_UNAVAILABLE", `无法连接内置浏览器：${lastError?.message ?? "未找到 browser-client.mjs"}`);
}

export function normalizePrompt(value) {
  let prompt = String(value ?? "").trim();
  if (prompt.startsWith('"') && prompt.endsWith('"')) {
    prompt = prompt.slice(1, -1).replace(/""/g, '"');
  }
  if (!prompt) throw new DoubaoError("EMPTY_PROMPT", "提示词为空");
  return prompt;
}

export function isStartConfirmedText(value) {
  return START_CONFIRM_PATTERN.test(String(value ?? ""));
}

export function isVideoReadyText(value) {
  const text = String(value ?? "");
  return isStartConfirmedText(text) && text.includes("视频生成好了");
}

export function isSessionShareTestId(value) {
  return String(value ?? "") === SESSION_SHARE_TESTID;
}

export function isSessionShareButton(candidate) {
  return Boolean(candidate?.visible) && isSessionShareTestId(candidate.testId);
}

export async function startVideoTask(iab, task, options = {}) {
  const attempts = Math.max(1, options.attempts ?? 2);
  const startedAt = Date.now();
  const tab = options.tab ?? (await iab.tabs.new());
  let last = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const result = await submitVideoTask(tab, task, { reusePage: attempt > 1 || options.reusePage });
      await tab.markHandoff();
      return { ok: true, index: 0, name: task.name ?? "", tab, attempt, elapsedMs: Date.now() - startedAt, ...result };
    } catch (error) {
      last = { ok: false, index: 0, name: task.name ?? "", tab, attempt, elapsedMs: Date.now() - startedAt, error: errorInfo(error) };
      const fatal = ["LOGIN_REQUIRED", "BROWSER_UNAVAILABLE", "EMPTY_IMAGES", "EMPTY_PROMPT", "IMAGE_NOT_FOUND", "VIDEO_MODE_MISSING"];
      if (fatal.includes(error?.code) || attempt === attempts) return last;
    }
  }
  return last;
}

export async function startVideoTasks(iab, tasks, options = {}) {
  if (!Array.isArray(tasks) || tasks.length === 0) {
    throw new DoubaoError("EMPTY_TASKS", "没有可提交的视频任务");
  }

  const results = [];
  for (let index = 0; index < tasks.length; index += 1) {
    const task = tasks[index];
    const result = await startVideoTask(iab, task, options);
    results.push({ ...result, index, name: task.name ?? "" });
    if (result.error?.code === "LOGIN_REQUIRED" || result.error?.code === "BROWSER_UNAVAILABLE") break;
    await options.onProgress?.(results.at(-1));
  }
  return results;
}

export async function prepareComposer(tab) {
  await openCreatePage(tab);
  await assertLoggedIn(tab);
  await selectVideoMode(tab);
  await ensureSettings(tab);
  const model = cleanText(await modelButton(tab).innerText({ timeoutMs: 10_000 }));
  const format = cleanText(await ratioButton(tab).innerText({ timeoutMs: 10_000 }));
  return { model, format, url: await safeUrl(tab) };
}

export async function finishVideoTask(tab, options = {}) {
  const timeoutMs = options.timeoutMs ?? 360_000;
  const wait = await waitForVideo(tab, timeoutMs);
  if (wait.status !== "ready") {
    await tab.markHandoff();
    return { status: wait.status, tab, waitedMs: wait.waitedMs, url: await safeUrl(tab), diagnostics: await collectDiagnostics(tab) };
  }

  let shareLink = null;
  let shareError = null;
  if (options.getShareLink !== false) {
    try {
      shareLink = await getShareLink(tab);
    } catch (error) {
      shareError = error?.message ?? String(error);
    }
  }
  if (options.getShareLink !== false && !shareLink) {
    await tab.markHandoff();
    return {
      status: "share_unavailable",
      tab,
      shareError,
      url: await safeUrl(tab),
      diagnostics: await collectDiagnostics(tab),
    };
  }
  await tab.markDeliverable();
  return { status: "ready", tab, shareLink, shareError, url: await safeUrl(tab) };
}

async function collectDiagnostics(tab) {
  const chip = videoSkillChip(tab);
  const chipVisible = (await chip.count()) ? await chip.isVisible().catch(() => false) : false;
  const model = await modelButton(tab).innerText({ timeoutMs: 5_000 }).then(cleanText).catch(() => "");
  const ratio = await ratioButton(tab).innerText({ timeoutMs: 5_000 }).then(cleanText).catch(() => "");
  const tail = await bodyText(tab).then((body) => body.slice(-500)).catch(() => "");
  const videoCount = await tab.playwright.evaluate(() => document.querySelectorAll("video").length).catch(() => 0);
  return { chipVisible, model, ratio, videoCount, tail };
}

export async function runVideoTasks(iab, tasks, options = {}) {
  const started = await startVideoTasks(iab, tasks, options);
  const finished = await Promise.all(
    started.map(async (item) => {
      if (!item.ok) return { ...item, status: "start_failed" };
      try {
        const result = await finishVideoTask(item.tab, options);
        return { index: item.index, name: item.name, route: item.route, ...result };
      } catch (error) {
        return { index: item.index, name: item.name, route: item.route, status: "finish_failed", error: errorInfo(error) };
      }
    }),
  );
  return finished;
}

export async function waitForVideo(tab, timeoutMs = 360_000) {
  const startedAt = Date.now();
  const deadline = startedAt + timeoutMs;
  while (Date.now() < deadline) {
    const body = await bodyText(tab);
    if (body.includes("视频生成好了")) {
      return {
        status: isVideoReadyText(body) ? "ready" : "start_not_confirmed",
        waitedMs: Date.now() - startedAt,
      };
    }
    if (REJECT_PATTERN.test(body.slice(-1500))) {
      return { status: "rejected", waitedMs: Date.now() - startedAt };
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await tab.playwright.waitForTimeout(Math.min(60_000, remaining));
  }
  return { status: "pending", waitedMs: Date.now() - startedAt };
}

export function getShareLink(tab) {
  const next = shareLinkQueue.then(() => readShareLink(tab));
  shareLinkQueue = next.catch(() => {});
  return next;
}

async function readShareLink(tab) {
  const buttons = tab.playwright.locator('button[aria-label="分享链接"]');
  const deadline = Date.now() + 20_000;
  let button = null;
  while (Date.now() < deadline && !button) {
    const count = await buttons.count();
    const candidates = [];
    for (let index = 0; index < count; index += 1) {
      const candidate = buttons.nth(index);
      candidates.push({
        index,
        visible: await candidate.isVisible().catch(() => false),
        testId: await candidate.getAttribute("data-testid").catch(() => null),
      });
    }
    const selected = candidates.find(isSessionShareButton);
    if (selected) button = buttons.nth(selected.index);
    if (!button) await tab.playwright.waitForTimeout(500);
  }
  if (!button) {
    throw new DoubaoError("SESSION_SHARE_UNAVAILABLE", "没有找到会话级分享按钮");
  }
  const sentinel = `__doubao_share_${Date.now()}__`;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    await tab.clipboard.writeText(sentinel);
    await button.click({ timeoutMs: 10_000 });
    for (let read = 0; read < 12; read += 1) {
      await tab.playwright.waitForTimeout(300);
      const value = (await tab.clipboard.readText()).trim();
      if (SHARE_LINK_PATTERN.test(value)) return value;
    }
  }

  throw new DoubaoError("SHARE_LINK_MISSING", "分享按钮已点击，但没有读到豆包分享链接");
}

async function submitVideoTask(tab, task, options = {}) {
  const images = Array.isArray(task.images) ? task.images : [];
  if (images.length === 0) throw new DoubaoError("EMPTY_IMAGES", "没有参考图");
  await Promise.all(images.map(assertFile));

  const prompt = normalizePrompt(task.prompt);
  if (options.reusePage) {
    await ensureComposerReady(tab);
  } else {
    await openCreatePage(tab);
    await assertLoggedIn(tab);
  }
  await selectVideoMode(tab);
  await ensureSettings(tab);
  await uploadImages(tab, images);
  await ensureVideoModeForSend(tab);
  await fillPrompt(tab, prompt);
  if (task.dryRun) {
    const model = cleanText(await modelButton(tab).innerText({ timeoutMs: 10_000 }));
    const format = cleanText(await ratioButton(tab).innerText({ timeoutMs: 10_000 }));
    return { status: "dry_run", route: "dry_run", model, format, imageCount: images.length, promptLength: prompt.length };
  }
  const route = await submitCurrentPrompt(tab);
  return { status: "submitted", route, imageCount: images.length, promptLength: prompt.length };
}

async function ensureComposerReady(tab) {
  try {
    await waitForEditor(tab, 10_000);
  } catch {
    await openCreatePage(tab);
    await assertLoggedIn(tab);
  }
}

async function openCreatePage(tab) {
  await tab.goto(DOUBAO_CREATE_URL);
  await tab.playwright.waitForLoadState({ state: "domcontentloaded", timeoutMs: 30_000 });
  try {
    await waitForEditor(tab, 20_000);
  } catch (error) {
    if (await hasLoginButton(tab)) {
      throw new DoubaoError("LOGIN_REQUIRED", "豆包未登录，请先在页面右上角登录");
    }
    throw new DoubaoError("EDITOR_NOT_READY", `创作页输入框未就绪：${error?.message ?? error}`);
  }
}

async function assertLoggedIn(tab) {
  if (await hasLoginButton(tab)) {
    throw new DoubaoError("LOGIN_REQUIRED", "豆包未登录，请先在页面右上角登录");
  }
}

async function hasLoginButton(tab) {
  const buttons = tab.playwright.locator("button").filter({ hasText: /^登录$/ });
  const count = await buttons.count();
  for (let index = 0; index < count; index += 1) {
    if (await buttons.nth(index).isVisible()) return true;
  }
  return false;
}

async function selectVideoMode(tab) {
  await ensureVideoSkillSelected(tab);
  await modelButton(tab).waitFor({ state: "visible", timeoutMs: 15_000 });
}

async function ensureSettings(tab) {
  const model = modelButton(tab);
  let modelText = cleanText(await model.innerText({ timeoutMs: 10_000 }));
  await model.click({ timeoutMs: 10_000 });
  const option = tab.playwright.getByText(DEFAULT_MODEL, { exact: true }).last();
  await option.waitFor({ state: "visible", timeoutMs: 10_000 });
  await option.click({ timeoutMs: 10_000 });
  await tab.playwright.waitForTimeout(500);
  modelText = cleanText(await model.innerText({ timeoutMs: 10_000 }));
  if (!modelText.includes(DEFAULT_MODEL)) {
    throw new DoubaoError("MODEL_MISMATCH", `模型不是 ${DEFAULT_MODEL}：${modelText}`);
  }

  let ratioText = cleanText(await ratioButton(tab).innerText({ timeoutMs: 10_000 }));
  if (!ratioText.includes(DEFAULT_RATIO)) {
    await selectFormat(tab);
  } else if (parseSeconds(ratioText) !== DURATION_SECONDS) {
    await setDurationSeconds(tab, DURATION_SECONDS);
    await editorLocator(tab).click({ timeoutMs: 10_000 });
    await tab.playwright.waitForTimeout(200);
  }
  ratioText = cleanText(await ratioButton(tab).innerText({ timeoutMs: 10_000 }));
  if (!ratioText.includes(`${DEFAULT_RATIO} · ${DEFAULT_DURATION}`)) {
    throw new DoubaoError("FORMAT_MISMATCH", `比例或时长不对：${ratioText}`);
  }
}

async function selectFormat(tab) {
  const ratio = ratioButton(tab);
  const current = cleanText(await ratio.innerText({ timeoutMs: 10_000 }));
  if (!current.includes(DEFAULT_RATIO)) {
    await ratio.click({ timeoutMs: 10_000 });
    const ratioOption = tab.playwright.locator("button").filter({ hasText: /^16:9$/ }).last();
    await ratioOption.waitFor({ state: "visible", timeoutMs: 10_000 });
    await ratioOption.click({ timeoutMs: 10_000 });
    await tab.playwright.waitForTimeout(300);
  }
  await setDurationSeconds(tab, DURATION_SECONDS);
  await editorLocator(tab).click({ timeoutMs: 10_000 });
  await tab.playwright.waitForTimeout(200);
}

function parseSeconds(text) {
  const match = String(text).match(/·\s*(\d+)s/);
  return match ? Number(match[1]) : null;
}

async function setDurationSeconds(tab, target) {
  for (let step = 0; step < 16; step += 1) {
    const text = cleanText(await ratioButton(tab).innerText({ timeoutMs: 10_000 }));
    const seconds = parseSeconds(text);
    if (seconds === target) return text;
    if (seconds == null) throw new DoubaoError("FORMAT_MISMATCH", `读不到时长：${text}`);

    const slider = tab.playwright.locator('[role="slider"]').first();
    if ((await slider.count()) === 0) {
      await ratioButton(tab).click({ timeoutMs: 10_000 });
      await tab.playwright.waitForTimeout(200);
      continue;
    }
    await slider.click({ timeoutMs: 8_000 });
    await slider.press(seconds < target ? "ArrowRight" : "ArrowLeft");
    await tab.playwright.waitForTimeout(120);
  }
  throw new DoubaoError("FORMAT_MISMATCH", `时长没调到 ${target}s`);
}

async function uploadImages(tab, images) {
  const before = await countAttachments(tab);
  const modelIndex = await tab.playwright.evaluate(() => {
    const buttons = [...document.querySelectorAll("button")];
    return buttons.findIndex((button) => /^模型\s/.test((button.innerText || "").trim()));
  });
  if (modelIndex <= 0) throw new DoubaoError("FILE_INPUT_MISSING", "没有找到参考图上传入口");
  const trigger = tab.playwright.locator("button").nth(modelIndex - 1);

  const chooserPromise = tab.playwright.waitForEvent("filechooser", { timeoutMs: 15_000 });
  try {
    await trigger.click({ timeoutMs: 10_000 });
  } catch (error) {
    chooserPromise.catch(() => {});
    throw error;
  }
  let chooser;
  try {
    chooser = await chooserPromise;
  } catch (error) {
    throw new DoubaoError("FILE_CHOOSER_TIMEOUT", `等待图片选择器超时：${error?.message ?? error}`);
  }
  if (!chooser.isMultiple()) throw new DoubaoError("MULTI_UPLOAD_UNSUPPORTED", "图片上传入口不支持多选");
  await chooser.setFiles(images, { timeoutMs: 120_000 });

  const target = before + images.length;
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if ((await countAttachments(tab)) >= target) return;
    await tab.playwright.waitForTimeout(500);
  }
  throw new DoubaoError("UPLOAD_INCOMPLETE", `参考图未全部上传：应为 ${images.length} 张，当前 ${(await countAttachments(tab)) - before} 张`);
}

async function fillPrompt(tab, prompt) {
  const editor = editorLocator(tab);
  await editor.click({ timeoutMs: 10_000 });
  await editor.press("ControlOrMeta+A");
  await editor.press("Backspace");
  await tab.clipboard.writeText(prompt);
  await editor.press("ControlOrMeta+V");
}

async function submitCurrentPrompt(tab) {
  await ensureVideoSkillSelected(tab);
  const send = tab.playwright.locator('button[aria-label="发送"]').first();
  await send.waitFor({ state: "visible", timeoutMs: 15_000 });
  const baseline = await bodyText(tab);
  await send.click({ timeoutMs: 10_000 });

  let route = await waitForStart(tab, 30_000, baseline);
  if (route === "confirm") {
    await waitForTextStable(tab, { quietMs: 900, timeoutMs: 20_000 });
    await ensureVideoModeForSend(tab);
    await fillPrompt(tab, CONFIRM_TEXT);
    await ensureVideoModeForSend(tab);
    const confirmBaseline = await bodyText(tab);
    const confirmSend = tab.playwright.locator('button[aria-label="发送"]').first();
    await confirmSend.waitFor({ state: "visible", timeoutMs: 10_000 });
    await confirmSend.click({ timeoutMs: 10_000 });
    const confirmedRoute = await waitForStart(tab, 45_000, confirmBaseline);
    if (confirmedRoute === "confirm") {
      throw new DoubaoError("START_NOT_CONFIRMED", "确认语再次触发了参数确认，视频没有开始生成");
    }
    return "confirmed";
  }
  return route;
}

async function ensureVideoModeForSend(tab) {
  const model = modelButton(tab);
  let inVideoMode = false;
  try {
    inVideoMode = (await model.count()) > 0 && (await model.isVisible());
  } catch {}

  if (!inVideoMode) {
    await ensureVideoSkillSelected(tab);
  }

  await model.waitFor({ state: "visible", timeoutMs: 15_000 });
  await tab.playwright.waitForTimeout(600);
  await ensureVideoSkillSelected(tab);
  await ratioButton(tab).waitFor({ state: "visible", timeoutMs: 15_000 });
  await ensureSettings(tab);
}

async function ensureVideoSkillSelected(tab) {
  const chip = videoSkillChip(tab);
  if ((await chip.count()) && (await chip.isVisible())) return;

  const videoSkill = tab.playwright.locator("button").filter({ hasText: /^视频生成$/ }).last();
  if ((await videoSkill.count()) === 0 || !(await videoSkill.isVisible())) {
    throw new DoubaoError("VIDEO_MODE_MISSING", "没有找到视频生成技能按钮");
  }
  await videoSkill.click({ timeoutMs: 10_000 });
  await chip.waitFor({ state: "visible", timeoutMs: 15_000 });
}

async function waitForStart(tab, timeoutMs, baseline = "") {
  const deadline = Date.now() + timeoutMs;
  const submittedAt = Date.now();
  let tail = "";
  while (Date.now() < deadline) {
    const body = await bodyText(tab);
    const baselineMatched = Boolean(baseline) && body.startsWith(baseline);
    const fresh = baselineMatched ? body.slice(baseline.length) : body.slice(-3_000);
    tail = fresh.slice(-3_000);
    if (REJECT_PATTERN.test(tail)) {
      throw new DoubaoError("VIDEO_MODE_REJECTED", "提示词进入了普通聊天，没有进入视频生成模式");
    }
    if (tail.includes("确认后我再开始生成视频")) return "confirm";
    if (isStartConfirmedText(tail)) return "direct";
    if (tail.includes("视频生成好了")) return "direct";
    if (tail.includes("已生成代码")) {
      throw new DoubaoError("START_NOT_CONFIRMED", "豆包返回了普通对话代码块，没有真正开始视频生成");
    }
    await tab.playwright.waitForTimeout(1_000);
  }
  throw new DoubaoError("START_NOT_CONFIRMED", `发送后未识别到开始生成：${tail.slice(-400)}`);
}

async function waitForTextStable(tab, { quietMs = 900, timeoutMs = 20_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = "";
  let stableSince = Date.now();
  while (Date.now() < deadline) {
    const body = await bodyText(tab);
    const streaming = await tab.playwright
      .evaluate(() =>
        [...document.querySelectorAll('[data-streaming="true"]')].some(
          (node) => node.offsetWidth > 0 || node.offsetHeight > 0,
        ),
      )
      .catch(() => false);
    if (!streaming && body === last) {
      if (Date.now() - stableSince >= quietMs) return body;
    } else {
      last = body;
      stableSince = Date.now();
    }
    await tab.playwright.waitForTimeout(200);
  }
  return last;
}

async function countAttachments(tab) {
  return tab.playwright.evaluate(() => {
    return [...document.querySelectorAll("img")].filter((image) => {
      const src = image.getAttribute("src") ?? "";
      const rect = image.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && (src.startsWith("blob:") || src.startsWith("data:"));
    }).length;
  });
}

function editorLocator(tab) {
  return tab.playwright.locator(".ProseMirror").first();
}

async function waitForEditor(tab, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const editor = editorLocator(tab);
    try {
      if (await editor.count()) {
        if (await editor.isVisible()) return;
      }
    } catch {}
    await tab.playwright.waitForTimeout(500);
  }
  throw new DoubaoError("EDITOR_NOT_READY", "创作页输入框未就绪");
}

function modelButton(tab) {
  return tab.playwright.locator("button").filter({ hasText: /^模型\s/ }).first();
}

function videoSkillChip(tab) {
  return tab.playwright.getByTestId("skill_input_exit_button").filter({ hasText: /视频生成/ }).first();
}

function ratioButton(tab) {
  return tab.playwright.locator("button").filter({ hasText: RATIO_BUTTON_PATTERN }).first();
}

async function bodyText(tab) {
  return tab.playwright.locator("body").innerText({ timeoutMs: 15_000 });
}

async function assertFile(filePath) {
  const info = await stat(filePath).catch(() => null);
  if (!info?.isFile()) throw new DoubaoError("IMAGE_NOT_FOUND", `参考图不存在：${filePath}`);
}

async function safeUrl(tab) {
  try {
    return await tab.url();
  } catch {
    return null;
  }
}

function cleanText(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

function errorInfo(error) {
  return {
    code: error?.code ?? "UNKNOWN",
    message: error?.message ?? String(error),
  };
}
