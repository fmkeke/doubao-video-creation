export const DOUBAO_CREATE_URL = "https://www.doubao.com/chat/create-image";
export const DEFAULT_MODEL = "Seedance 2.0 Mini";
export const DEFAULT_RATIO = "16:9";
export const DEFAULT_DURATION = "10s";

export async function sendDoubaoTask(iab, { images, prompt }) {
  if (!Array.isArray(images) || images.length === 0) throw new Error("images is required");
  if (!String(prompt ?? "").trim()) throw new Error("prompt is required");

  const tab = await iab.tabs.new();
  await tab.goto(DOUBAO_CREATE_URL);
  await tab.playwright.waitForLoadState({ state: "domcontentloaded", timeoutMs: 30_000 });
  await tab.playwright.locator(".ProseMirror").last().waitFor({ state: "visible", timeoutMs: 30_000 });

  const button = (pattern) => tab.playwright.locator("button").filter({ hasText: pattern });

  await button(/^视频$/).click({ timeoutMs: 10_000 });
  await button(/^模型\s/).waitFor({ state: "visible", timeoutMs: 10_000 });
  await button(/^模型\s/).first().click({ timeoutMs: 10_000 });
  await tab.playwright.getByText(DEFAULT_MODEL, { exact: true }).last().click({ timeoutMs: 10_000 });

  await button(/^(自动|16:9)\s*·\s*10s$/).last().click({ timeoutMs: 10_000 });
  await button(/^16:9$/).last().click({ timeoutMs: 10_000 });
  await tab.playwright.locator(".ProseMirror").last().click({ timeoutMs: 10_000 });

  const chooserPromise = tab.playwright.waitForEvent("filechooser", { timeoutMs: 10_000 });
  await tab.playwright.getByTestId("image-creation-chat-input-picture-reference-button").click({ timeoutMs: 10_000 });
  const chooser = await chooserPromise;
  await chooser.setFiles(images);

  await button(/^视频$/).click({ timeoutMs: 10_000 });

  const editor = tab.playwright.locator(".ProseMirror").last();
  await editor.click({ timeoutMs: 10_000 });
  await editor.press("ControlOrMeta+A");
  await editor.press("Backspace");
  await tab.clipboard.writeText(String(prompt));
  await editor.press("ControlOrMeta+V");

  await tab.playwright.locator('button[aria-label="发送"]').click({ timeoutMs: 10_000 });
  await tab.markHandoff();
  return tab;
}
