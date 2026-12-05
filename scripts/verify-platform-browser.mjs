import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { chromium } from "playwright";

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

const browser = await chromium.launch({ headless: true });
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

  const firstPage = await openApp();
  assert.equal(await firstPage.evaluate(() => window.MilaFSRS.directionForMode("typed-ar-he", "he-ar")), "ar-he");
  const firstStage = await enterFirstStage(firstPage);
  await assertStageQuiz(firstPage, firstStage, false);
  await firstPage.close();

  const secondPage = await openApp();
  const secondStage = await enterFirstStage(secondPage);
  await assertStageQuiz(secondPage, secondStage, true);
  await secondPage.close();

  assert.deepEqual(pageErrors, [], "the application must not throw uncaught browser exceptions");
  await context.close();
  console.log("Mila platform Chromium smoke test passed: app boot, stage navigation, both stage quiz entry points, correct source label, and stage-owned first question.");
} finally {
  await browser.close();
  await new Promise(resolveClose => server.close(resolveClose));
}
