import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { chromium, firefox, webkit } from "playwright";

const root = resolve(".");
const mimeTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json; charset=utf-8"
};

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url || "/", "http://127.0.0.1");
    let pathname = decodeURIComponent(url.pathname);

    if (pathname === "/sync-config.js") {
      response.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" });
      response.end("window.__MILA_SYNC_CONFIG__ = {};");
      return;
    }
    if (pathname === "/api/monitoring-config") {
      response.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      response.end(JSON.stringify({ enabled: false }));
      return;
    }
    if (pathname === "/manifest") {
      response.writeHead(200, { "content-type": "application/manifest+json; charset=utf-8" });
      response.end(JSON.stringify({ name: "Mila YAELNet Test", short_name: "Mila", start_url: "/", display: "standalone" }));
      return;
    }
    if (pathname === "/health") {
      response.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      response.end(JSON.stringify({ ok: true }));
      return;
    }

    if (pathname === "/") pathname = "/index.html";
    const relative = pathname.replace(/^\/+/, "");
    const filePath = resolve(root, relative);
    if (filePath !== root && !filePath.startsWith(root + sep)) {
      response.writeHead(403);
      response.end("Forbidden");
      return;
    }

    const body = await readFile(filePath);
    response.writeHead(200, {
      "content-type": mimeTypes[extname(filePath)] || "application/octet-stream",
      "cache-control": "no-store"
    });
    response.end(body);
  } catch (error) {
    response.writeHead(error?.code === "ENOENT" ? 404 : 500);
    response.end(error?.code === "ENOENT" ? "Not found" : "Test server error");
  }
});

const browserName = process.env.PLAYWRIGHT_BROWSER || "chromium";
const browserType = { chromium, firefox, webkit }[browserName];
if (!browserType) throw new Error("Unsupported PLAYWRIGHT_BROWSER: " + browserName);
const browser = await browserType.launch({ headless: true });
const pageErrors = [];
try {
  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  const context = await browser.newContext({
    serviceWorkers: "block",
    viewport: { width: 1366, height: 900 }
  });

  async function openApp() {
    const page = await context.newPage();
    page.on("pageerror", error => pageErrors.push(error.message));
    await page.goto(`http://127.0.0.1:${address.port}/`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() =>
      Boolean(window.MilaFSRSReady && window.MilaFSRS && document.querySelector("#appView .page-title")),
      undefined,
      { timeout: 60000 }
    );
    return page;
  }

  async function enterFirstStage(page) {
    await page.locator('#mainNav button[data-view="stages"]').click();
    await page.locator("#appView .page-title").filter({ hasText: "المراحل التعليمية" }).waitFor();
    const stageButton = page.locator('#appView [data-action="open-stage"]').first();
    const stageId = await stageButton.getAttribute("data-stage-id");
    assert.ok(stageId, "first stage must expose its stable stage ID");
    await stageButton.click();
    await page.locator('#appView [data-action="practice-stage-source"][data-stage-id="' + stageId + '"]').first().waitFor();
    return stageId;
  }

  async function assertStageQuiz(page, stageId, launchFromQuizTab) {
    if (launchFromQuizTab) {
      await page.locator('#appView [data-action="stage-tab"][data-tab="quiz"]').click();
      await page.locator('#appView [data-action="practice-stage-source"][data-stage-id="' + stageId + '"]:not([data-source])').waitFor();
    }
    const launch = page.locator('#appView [data-action="practice-stage-source"][data-stage-id="' + stageId + '"]:not([data-source])').first();
    await launch.click();
    await page.locator("#appView .session-footnote").first().waitFor();
    await page.locator("#appView .question-prompt").waitFor();

    const sessionLabel = await page.locator("#appView .session-footnote").first().innerText();
    assert.match(sessionLabel, /مرحلة محددة/, "stage quiz must identify its stage-scoped source");

    const prompt = (await page.locator("#appView .question-prompt").first().innerText()).trim();
    const promptBelongsToStage = await page.evaluate(({ stageId, prompt }) => {
      const normalize = value => String(value || "").normalize("NFC").trim();
      return window.YaelCatalog.officialWords()
        .some(word => word.stageId === stageId && normalize(word.he) === normalize(prompt));
    }, { stageId, prompt });
    assert.equal(promptBelongsToStage, true, "first question must belong to the selected stage");
  }

  async function targetWordIdForPrompt(page) {
    const prompt = (await page.locator("#appView .question-prompt").innerText()).trim();
    return page.evaluate(value => {
      const normalize = text => String(text || "").normalize("NFC").trim();
      return window.YaelCatalog.officialWords().find(word => normalize(word.he) === normalize(value))?.id || null;
    }, prompt);
  }

  async function verifyCorrectQuickAdvance(page) {
    const before = (await page.locator("#appView .question-prompt").innerText()).trim();
    const targetId = await targetWordIdForPrompt(page);
    assert.ok(targetId, "current prompt must resolve to a vocabulary item");
    const choices = page.locator('#appView [data-action="answer-choice"]');
    assert.equal(await choices.count(), 4, "every MCQ must render exactly four choices");
    await page.locator('#appView [data-action="answer-choice"][data-word-id="' + targetId + '"]').click();
    await page.waitForFunction(previous => {
      const current = document.querySelector("#appView .question-prompt")?.textContent?.trim();
      return Boolean(current && current !== previous);
    }, before, { timeout: 4000 });
  }

  async function verifyIncorrectRequiresManualAdvance(page) {
    const before = (await page.locator("#appView .question-prompt").innerText()).trim();
    const targetId = await targetWordIdForPrompt(page);
    assert.ok(targetId, "current prompt must resolve to a vocabulary item");
    const wrongId = await page.locator('#appView [data-action="answer-choice"]').evaluateAll(
      (buttons, correctId) => buttons.find(button => button.dataset.wordId !== correctId)?.dataset.wordId,
      targetId
    );
    assert.ok(wrongId, "an incorrect alternative must be available");
    await page.locator('#appView [data-action="answer-choice"][data-word-id="' + wrongId + '"]').click();
    await page.locator("#appView .answer-feedback.bad").waitFor();
    await page.waitForTimeout(900);
    assert.equal((await page.locator("#appView .question-prompt").innerText()).trim(), before,
      "incorrect answers must not auto-advance");
    await page.locator('#appView [data-action="next-question"]').click();
    await page.waitForFunction(previous => {
      const current = document.querySelector("#appView .question-prompt")?.textContent?.trim();
      return Boolean(current && current !== previous);
    }, before, { timeout: 3000 });
  }

  const firstPage = await openApp();
  assert.equal(await firstPage.evaluate(() => window.MilaFSRS.directionForMode("typed-ar-he", "he-ar")), "ar-he");
  const firstStage = await enterFirstStage(firstPage);
  await assertStageQuiz(firstPage, firstStage, false);
  await verifyCorrectQuickAdvance(firstPage);
  await firstPage.close();

  const secondPage = await openApp();
  const secondStage = await enterFirstStage(secondPage);
  await assertStageQuiz(secondPage, secondStage, true);
  await verifyIncorrectRequiresManualAdvance(secondPage);
  await secondPage.close();

  // Exercise the actual responsive layout at phone, tablet, laptop, and wide
  // desktop widths. Assert document-level overflow, not just the app container.
  const responsivePage = await openApp();
  for (const viewport of [
    { width: 360, height: 800 },
    { width: 390, height: 844 },
    { width: 768, height: 1024 },
    { width: 1366, height: 900 },
    { width: 1920, height: 1080 }
  ]) {
    await responsivePage.setViewportSize(viewport);
    await responsivePage.locator("#appView .page-title").waitFor();
    const dimensions = await responsivePage.evaluate(() => ({
      viewport: document.documentElement.clientWidth,
      document: document.documentElement.scrollWidth,
      body: document.body.scrollWidth
    }));
    assert.ok(
      dimensions.document <= dimensions.viewport + 1 && dimensions.body <= dimensions.viewport + 1,
      "horizontal overflow at " + viewport.width + "px: " + JSON.stringify(dimensions)
    );
  }

  // The hidden file input must accept a malformed JSON file and reject it
  // without opening the destructive restore confirmation or changing storage.
  await responsivePage.locator('#mainNav button[data-view="settings"]').click();
  await responsivePage.locator("#backupFile").waitFor({ state: "attached" });
  const beforeInvalidImport = await responsivePage.evaluate(() =>
    Object.fromEntries(Object.keys(localStorage).sort().map(key => [key, localStorage.getItem(key)]))
  );
  await responsivePage.locator("#backupFile").setInputFiles({
    name: "invalid-backup.json",
    mimeType: "application/json",
    buffer: Buffer.from("{ definitely not valid JSON")
  });
  await responsivePage.locator("#toast:not([hidden])").waitFor();
  const invalidImportMessage = await responsivePage.locator("#toast").innerText();
  assert.match(invalidImportMessage, /JSON صالح|غير صالحة|تعذرت قراءة/);
  assert.equal(
    await responsivePage.locator("#modalRoot").innerText(),
    "",
    "invalid backup must not open the restore confirmation modal"
  );
  const afterInvalidImport = await responsivePage.evaluate(() =>
    Object.fromEntries(Object.keys(localStorage).sort().map(key => [key, localStorage.getItem(key)]))
  );
  assert.deepEqual(afterInvalidImport, beforeInvalidImport, "invalid backup must not mutate local learner data");
  await responsivePage.close();

  assert.deepEqual(pageErrors, [], "the application must not throw uncaught browser exceptions");
  await context.close();
  console.log("Mila platform Chromium smoke test passed: app boot, stage navigation, both stage quiz entry points, correct source label, and stage-owned first question.");
} finally {
  await browser.close();
  await new Promise(resolveClose => server.close(resolveClose));
}
