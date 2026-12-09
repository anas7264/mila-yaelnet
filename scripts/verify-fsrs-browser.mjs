import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";

const adapterPath = resolve("static/fsrs-engine.mjs");
const html = `<!doctype html>
<meta charset="utf-8">
<title>Mila FSRS browser integration</title>
<script type="module">
  try {
    const [adapter, library] = await Promise.all([
      import("/static/fsrs-engine.mjs?v=4"),
      import("https://cdn.jsdelivr.net/npm/ts-fsrs@6.0.1/+esm")
    ]);
    const engine = await adapter.createFSRSEngine(library);
    const now = Date.parse("2026-12-05T10:00:00.000Z");
    const first = engine.reviewCardState(null, "browser-word", "he-ar", "easy", now);
    const firstAgain = engine.reviewCardState(null, "browser-again", "he-ar", "again", now);
    const second = engine.reviewCardState(JSON.parse(JSON.stringify(first)), "browser-word", "he-ar", "again", now + 86400000);
    const third = engine.reviewCardState(JSON.parse(JSON.stringify(second)), "browser-word", "he-ar", "good", now + 86460000);
    const reverse = engine.reviewCardState(null, "browser-word", "ar-he", "hard", now);
    const legacy = engine.reviewCardState({
      version: 1, wordId: "browser-legacy", direction: "he-ar", legacyDueOnly: true,
      card: {
        cardId: "browser-legacy::he-ar",
        dueAt: new Date(now - 7 * 86400000),
        lastReviewAt: null, stabilityFast: 0, stability: 0, difficulty: 0,
        reps: 0, lapses: 0, scheduledDays: 0, state: 0, scheduleStatus: "new"
      }
    }, "browser-legacy", "he-ar", "good", now);
    window.__FSRS_BROWSER_RESULT__ = {
      ok: true,
      firstReps: first.card.reps,
      firstRevlogRating: first.revlog.rating,
      firstRevlogState: first.revlog.state,
      firstRevlogTime: Date.parse(first.revlog.reviewTime),
      firstAgainState: firstAgain.card.state,
      firstAgainSchedule: firstAgain.card.scheduleStatus,
      firstAgainDueAt: Date.parse(firstAgain.card.dueAt),
      lapseCount: second.card.lapses,
      relearningState: second.card.state,
      restoredReps: third.card.reps,
      reverseCardId: reverse.card.cardId,
      legacyReps: legacy.card.reps,
      legacyLastReviewAt: legacy.card.lastReviewAt,
      dueAt: engine.getDueAt({ fsrs: { "he-ar": third } }, "he-ar")
    };
  } catch (error) {
    window.__FSRS_BROWSER_RESULT__ = { ok: false, error: error?.stack || String(error) };
  }
</script>`;

const server = createServer(async (request, response) => {
  const pathname = new URL(request.url, "http://127.0.0.1").pathname;
  if (pathname === "/") {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(html);
    return;
  }
  if (pathname === "/static/fsrs-engine.mjs") {
    response.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" });
    response.end(await readFile(adapterPath));
    return;
  }
  response.writeHead(404);
  response.end("Not found");
});

const browser = await chromium.launch({ headless: true });
try {
  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  const page = await browser.newPage();
  page.on("pageerror", error => { throw error; });
  await page.goto(`http://127.0.0.1:${address.port}/`);
  await page.waitForFunction(() => Boolean(window.__FSRS_BROWSER_RESULT__), undefined, { timeout: 45000 });
  const result = await page.evaluate(() => window.__FSRS_BROWSER_RESULT__);
  assert.equal(result.ok, true, result.error || "Browser FSRS initialization failed");
  assert.equal(result.firstReps, 1);
  assert.equal(result.firstRevlogRating, 4);
  assert.equal(result.firstRevlogState, 0);
  assert.equal(result.firstRevlogTime, Date.parse("2026-12-05T10:00:00.000Z"));
  assert.equal(result.firstAgainState, 1);
  assert.equal(result.firstAgainSchedule, "learning");
  assert.ok(result.firstAgainDueAt > Date.parse("2026-12-05T10:00:00.000Z"));
  assert.ok(result.firstAgainDueAt <= Date.parse("2026-12-05T10:01:02.000Z"));
  assert.equal(result.lapseCount, 1);
  assert.equal(result.relearningState, 3);
  assert.equal(result.restoredReps, 3);
  assert.equal(result.reverseCardId, "browser-word::ar-he");
  assert.equal(result.legacyReps, 1);
  assert.ok(Number.isFinite(Date.parse(result.legacyLastReviewAt)));
  assert.ok(Number.isFinite(result.dueAt));
  console.log("Browser CDN import and FSRS-7 review/restore integration passed", result);
} finally {
  await browser.close();
  await new Promise(resolveClose => server.close(resolveClose));
}
