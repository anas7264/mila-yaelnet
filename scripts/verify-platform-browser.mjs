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

  async function openApp({ seedLegacy = false } = {}) {
    const page = await context.newPage();
    // Register one dialog handler per page so confirms are accepted exactly once
    // across all dashboard, adaptive, and dictionary flows.
    page.on("dialog", dialog => dialog.accept());
    if (seedLegacy) {
      await page.addInitScript(() => {
        localStorage.setItem("__mila_learning_reset_v3", "1");
        localStorage.setItem("mila-yaelnet-studio-v3", JSON.stringify({
          version: 3, extras: [{ id: "stale-word", he: "he-stale-fixture", ar: "ar-stale-fixture" }],
          progress: { "stale-word": { attempts: 10, favorite: true } },
          mistakes: [{ wordId: "stale-word" }], sessions: [{ id: "stale-session" }]
        }));
        localStorage.setItem("mila-yaelnet-academic-v1", JSON.stringify({ progress: { "academic-001": { attempts: 99 } } }));
        localStorage.setItem("mila-yaelnet-adaptive-v1", JSON.stringify({ session: { queue: ["stale-word"] } }));
        localStorage.setItem("__mila_sync_meta_v1", JSON.stringify({ userId: "old-user", revision: 99 }));
        localStorage.setItem("__mila_sync_pending_v1", JSON.stringify({ mutationId: "stale-mutation" }));
        localStorage.setItem("__mila_sync_account_backup_v1_old-user", JSON.stringify({ snapshot: { entries: [["mila-yaelnet-studio-v3", "stale"]] } }));
        localStorage.setItem("supabase.auth.token", "preserve-auth-session");
      });
    }
    page.on("pageerror", error => pageErrors.push(error.message));
    await page.goto(`http://127.0.0.1:${address.port}/`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() =>
      Boolean(window.MilaFSRSReady && window.MilaFSRS && document.querySelector("#appView .page-title")),
      undefined,
      { timeout: 60000 }
    );
    return page;
  }

  async function assertDictionaryWorkspace(page) {
    const catalog = await page.evaluate(() => {
      const words = window.YaelCatalog?.officialWords?.() || [];
      const stageIds = new Set((window.YaelCatalog?.stages || []).map(stage => stage.id));
      return {
        stages: window.YaelCatalog?.stages?.length ?? -1,
        officialWords: words.length,
        rootCount: words.filter(word => word.root).length,
        exampleCount: words.filter(word => word.exampleHe && word.exampleAr).length,
        stageCoverage: words.filter(word => stageIds.has(word.stageId)).length,
        expandedWords: window.YaelExpandedVocabulary?.terms?.length ?? -1,
        academicWords: window.YaelAcademicTerms?.length ?? -1,
        stageCount: document.querySelector("#stageNavCount")?.textContent,
        libraryCount: document.querySelector("#libraryNavCount")?.textContent,
        staleWordVisible: document.body.innerText.includes("he-stale-fixture") || document.body.innerText.includes("ar-stale-fixture")
      };
    });
    assert.deepEqual(catalog, {
      stages: 18, officialWords: 1400, rootCount: 1088, exampleCount: 1400, stageCoverage: 1400,
      expandedWords: 0, academicWords: 0, stageCount: "18", libraryCount: "1400", staleWordVisible: false
    });

    await page.locator('#mainNav button[data-view="stages"]').click();
    await page.locator("#appView .page-title").filter({ hasText: "المراحل التعليمية" }).waitFor();
    assert.equal(await page.locator("#appView .stage-card").count(), 18);
    const firstStageWords = await page.evaluate(() => window.YaelCatalog.stages[0].wordCount);
    await page.locator('#appView [data-action="open-stage"]').first().click();
    const firstStageRows = Math.min(40, firstStageWords);
    assert.equal(await page.locator("#appView .word-row").count(), firstStageRows);
    assert.match(
      await page.locator("#appView .word-list-pagination").innerText(),
      new RegExp(`1–40 من ${firstStageWords} مفردة · الصفحة 1 من 2`)
    );
    await page.locator('#appView [data-action="word-list-page"][data-page="2"]').click();
    assert.equal(await page.locator("#appView .word-row").count(), firstStageWords - 40);
    assert.match(
      await page.locator("#appView .word-list-pagination").innerText(),
      new RegExp(`41–${firstStageWords} من ${firstStageWords} مفردة · الصفحة 2 من 2`)
    );
    await page.locator('#appView [data-action="word-list-page"][data-page="1"]').click();
    assert.equal(await page.locator("#appView .word-row").count(), firstStageRows);

    await page.locator('#mainNav button[data-view="library"]').click();
    await page.locator("#appView .page-title").filter({ hasText: "مكتبة الكلمات" }).waitFor();
    const firstPageMeta = await page.evaluate(() => {
      const firstPage = window.YaelCatalog.officialWords().slice(0, 40);
      return { total: window.YaelCatalog.officialWords().length, roots: firstPage.filter(word => word.root).length };
    });
    assert.equal(firstPageMeta.total, 1400);
    assert.equal(await page.locator("#appView .word-row").count(), 40);
    assert.equal(await page.locator("#appView .word-example").count(), 40);
    assert.equal(await page.locator('#appView .word-meta').filter({ hasText: /^الجذر:/ }).count(), firstPageMeta.roots);
    assert.match(await page.locator("#appView .word-list-pagination").innerText(), /يعرض 1–40 من 1400 مفردة · الصفحة 1 من 35/);
    assert.ok((await page.locator("#appView").innerText()).includes("1400"));

    // Search applies to the entire library before page slicing.
    const librarySearch = page.locator('#appView [data-input="library-search"]');
    await librarySearch.fill("סוגיה");
    await page.waitForFunction(() => document.querySelectorAll("#appView .word-row").length === 1);
    assert.equal(await page.locator("#appView .word-row").count(), 1);
    assert.equal(
      await page.locator("#appView .word-row [data-word-id]").first().getAttribute("data-word-id"),
      "yael-0043"
    );
    await librarySearch.fill("");
    await page.waitForFunction(() => document.querySelectorAll("#appView .word-row").length === 40);
    assert.equal(await page.locator("#appView .word-row").count(), 40);

    await page.locator("#adaptiveNavButton").click();
    await page.locator("#appView .adaptive-page").waitFor();
    assert.equal(await page.locator("#appView [data-adaptive-start]").count(), 4);
    assert.equal(await page.locator('#appView [data-adaptive-mode="recall"]').count(), 2);
    assert.equal(await page.locator('#appView [data-adaptive-mode="multiple-choice"]').count(), 2);
    assert.equal(await page.locator("#appView [data-adaptive-start]:disabled").count(), 0);

    // Exercise an actual four-option question and its FSRS self-rating in both
    // language directions, rather than asserting that the launch cards exist.

    for (const [direction, expectedLanguage] of [["he-ar", "he"], ["ar-he", "ar"]]) {
      await page.locator(`#appView [data-adaptive-mode="multiple-choice"][data-adaptive-start="${direction}"]`).click();
      await page.locator("#appView .adaptive-choice").nth(0).waitFor();
      assert.equal(
        await page.locator("#appView .adaptive-mcq-question .adaptive-prompt").getAttribute("lang"),
        expectedLanguage
      );
      assert.equal(await page.locator("#appView .adaptive-choice").count(), 4);
      await page.locator("#appView .adaptive-choice").nth(0).click();
      await page.locator("#appView .adaptive-retention-field").waitFor();
      assert.equal(await page.locator("#appView .adaptive-feedback").count(), 0, "answer feedback must stay hidden before retention self-report");
      assert.equal(await page.locator("#appView .adaptive-choice-mark").count(), 0, "correct choice must not be revealed before retention self-report");
      assert.equal(await page.locator("#appView [data-adaptive-retention]").count(), 6);
      if (direction === "he-ar") {
        await page.locator('#appView [data-adaptive-retention="1-3-days"]').click();
      } else {
        await page.locator('#appView [data-adaptive-retention=""]').click();
      }
      await page.locator("#appView .adaptive-feedback").waitFor();
      await page.locator('#appView [data-adaptive-rating="again"]').waitFor();
      await page.locator('#appView [data-adaptive-rating="again"]').click();
      await page.locator("#appView .adaptive-rating-saved").waitFor();
      const retentionEvent = await page.evaluate((expectedDirection) => {
        const state = JSON.parse(localStorage.getItem("mila-yaelnet-studio-v3") || "null");
        return Object.values(state?.learningEvents || {}).find(event =>
          event.mode === "adaptive-mcq-" + expectedDirection
        ) || null;
      }, direction);
      assert.ok(retentionEvent, "adaptive FSRS event must be persisted");
      assert.ok(Number.isFinite(Date.parse(retentionEvent.fsrsDueAt)), "FSRS due date must be stored with the answer");
      assert.ok(retentionEvent.fsrsRevlog, "the actual FSRS-7 revlog must be stored with the answer");
      assert.equal(retentionEvent.fsrsRevlog.rating, 1, "Again must be represented in the FSRS revlog");
      assert.equal(Date.parse(retentionEvent.fsrsRevlog.reviewTime), retentionEvent.at);
      if (direction === "he-ar") assert.equal(retentionEvent.retentionBand, "1-3-days");
      else assert.equal(retentionEvent.retentionBand, undefined);
      await page.locator('#appView [data-adaptive-action="exit"]').click();
      await page.locator('#adaptiveNavButton').waitFor();
      if (direction === "he-ar") {
        await page.locator("#adaptiveNavButton").click();
        await page.locator("#appView .adaptive-page").waitFor();
      }
    }
  }

  async function assertSmartLearningDashboard(page) {
    const unexpectedAIRequests = [];
    page.on("request", request => {
      if (new URL(request.url()).pathname === "/api/ai") unexpectedAIRequests.push(request.url());
    });
    await page.locator(".smart-learning-panel").waitFor();
    assert.match(await page.locator("#smart-learning-title").innerText(), /مسار تعلمك الذكي/);

    // Save onboarding preferences through the actual dashboard and verify
    // they are persisted inside the existing learner settings envelope.
    await page.locator('[data-smart-input="daily-minutes"]').fill("25");
    await page.locator('[data-smart-input="daily-goal"]').fill("12");
    await page.locator('[data-smart-input="preferred-direction"]').selectOption("ar-he");
    await page.locator('[data-smart-input="reminder-frequency"]').selectOption("each_visit");
    await page.locator('[data-smart-input="reminders-enabled"]').check();
    await page.locator('[data-action="smart-save-profile"]').click();
    const preferences = await page.evaluate(() => {
      const saved = JSON.parse(localStorage.getItem("mila-yaelnet-studio-v3") || "null");
      return saved?.settings?.smartLearning || null;
    });
    assert.equal(preferences?.dailyMinutes, 25);
    assert.equal(preferences?.dailyGoal, 12);
    assert.equal(preferences?.remindersEnabled, true);
    assert.equal(preferences?.preferredDirection, "ar-he");
    assert.equal(preferences?.reminderFrequency, "each_visit");
    assert.equal(preferences?.onboardingComplete, true);
    // Saving the reminder preference must update the visible dashboard without
    // requiring a route change or full-page reload.
    await page.locator('#appView [data-action="smart-dismiss-reminder"]').waitFor();
    await page.locator('#appView [data-action="smart-dismiss-reminder"]').click();
    assert.equal(await page.locator("#appView .smart-reminder-banner").count(), 0);
    assert.equal(await page.locator("#appView .smart-reminder-empty").count(), 1);

    // Exercise the real session bridge, not just the presence of dashboard
    // buttons. The first deliberately incorrect answer seeds a genuine weak
    // word/mistake so the corresponding adaptive queues have real source data.

    const startSmartSession = async (action, expectedTimer = null) => {
      await page.locator('#appView [data-action="' + action + '"]').click();
      await page.locator("#appView .question-card").waitFor();
      assert.match(await page.locator("#appView .question-kicker").innerText(), /ARABIC → HEBREW/);
      if (expectedTimer === null) {
        assert.equal(await page.locator("#sessionTimer").count(), 0);
      } else {
        await page.locator("#sessionTimer").waitFor();
      }
      await page.locator('#appView [data-action="exit-session"]').click();
      await page.locator(".smart-learning-panel").waitFor();
    };

    await page.locator('#appView [data-action="smart-practice-new"]').click();
    await page.locator("#appView .question-card").waitFor();
    const wrongOptionId = await page.evaluate(() => {
      const prompt = document.querySelector("#appView .question-prompt")?.textContent?.trim();
      const words = new Map(window.YaelCatalog.officialWords().map(word => [word.id, word]));
      const buttons = [...document.querySelectorAll("#appView .choice-button")];
      return buttons.find(button => words.get(button.dataset.wordId)?.ar !== prompt)?.dataset.wordId || null;
    });
    assert.ok(wrongOptionId, "the reverse-direction question must expose a non-matching distractor");
    await page.locator('#appView .choice-button[data-word-id="' + wrongOptionId + '"]').click();
    await page.locator("#appView .choice-button.incorrect").waitFor();
    await page.locator('#appView [data-action="exit-session"]').click();
    await page.locator(".smart-learning-panel").waitFor();

    await startSmartSession("smart-practice-weak");
    await startSmartSession("smart-practice-mistakes");
    await startSmartSession("smart-daily-quiz");
    await startSmartSession("smart-diagnostic");
    await startSmartSession("smart-timed-challenge", 60);
    await startSmartSession("smart-exam-simulation", 900);
    await startSmartSession("smart-accuracy-first");

    // The smart dashboard itself must remain usable on narrow screens.
    for (const viewport of [
      { width: 375, height: 844 },
      { width: 768, height: 900 },
      { width: 1366, height: 900 }
    ]) {
      await page.setViewportSize(viewport);
      const layout = await page.evaluate(() => ({
        viewport: document.documentElement.clientWidth,
        document: document.documentElement.scrollWidth,
        body: document.body.scrollWidth,
        panel: document.querySelector(".smart-learning-panel")?.getBoundingClientRect().width || 0
      }));
      assert.ok(layout.document <= layout.viewport + 1 && layout.body <= layout.viewport + 1,
        "smart dashboard horizontal overflow: " + JSON.stringify({ ...layout, requested: viewport.width }));
      assert.ok(layout.panel > 0, "smart dashboard panel must remain visible at " + viewport.width + "px");
    }

    // Search a real catalogue word, ask for its explanation, and verify a
    // grounded local result is shown for a guest without calling the API.
    const firstWord = await page.evaluate(() => window.YaelCatalog.officialWords()[0]);
    await page.locator('[data-smart-input="search"]').fill(firstWord.ar);
    await page.locator("#smart-search-results .smart-search-item").first().waitFor();
    await page.locator('#smart-search-results [data-action="smart-ai-explain"]').first().click();
    await page.locator(".smart-coach-dialog .smart-source-label").waitFor();
    assert.match(await page.locator(".smart-coach-dialog .smart-source-label").innerText(), /المحرك المحلي/);
    assert.deepEqual(unexpectedAIRequests, [], "guest local fallback must not call the Gemini endpoint");

    // The global coach is keyboard-accessible: focus stays inside the modal
    // and returns to the invoking control after dismissal.
    await page.keyboard.press("Escape");
    const coachTrigger = page.getByRole("button", { name: "افتح مساعد Mila الدراسي" });
    await coachTrigger.click();
    const coachDialog = page.locator(".smart-coach-dialog");
    await coachDialog.waitFor();
    await coachDialog.locator('[data-action="smart-coach-tab"][data-tab="essay"]').click();
    assert.equal(await page.evaluate(() => document.activeElement?.id), "smartCoachEssay",
      "switching to essay review must focus its text field");
    await coachDialog.locator('[data-action="smart-coach-tab"][data-tab="question"]').click();
    assert.equal(await page.evaluate(() => document.activeElement?.id), "smartCoachQuestion",
      "switching to the question tab must focus its text field");
    const closeCoach = coachDialog.locator('header button[data-action="smart-close-coach"]');
    const askCoach = coachDialog.locator('button[data-action="smart-coach-ask"]');
    await closeCoach.focus();
    await page.keyboard.press("Shift+Tab");
    assert.equal(await page.evaluate(() => document.activeElement?.dataset?.action), "smart-coach-ask",
      "Shift+Tab from the first control must wrap to the last control");
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement?.dataset?.action), "smart-close-coach",
      "Tab from the last control must wrap to the first control");
    await page.keyboard.press("Escape");
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")),
      "افتح مساعد Mila الدراسي", "closing the coach must restore focus to its trigger");

    // The dialog must fit a narrow mobile viewport without creating page-level
    // horizontal scrolling or extending beyond the visible screen.
    await page.setViewportSize({ width: 375, height: 844 });
    await coachTrigger.click();
    const mobileCoachLayout = await page.evaluate(() => {
      const dialog = document.querySelector(".smart-coach-dialog");
      const rect = dialog?.getBoundingClientRect();
      return {
        viewport: document.documentElement.clientWidth,
        document: document.documentElement.scrollWidth,
        body: document.body.scrollWidth,
        width: rect?.width || 0,
        height: rect?.height || 0,
        maxHeight: window.innerHeight
      };
    });
    assert.ok(mobileCoachLayout.document <= mobileCoachLayout.viewport + 1 &&
      mobileCoachLayout.body <= mobileCoachLayout.viewport + 1 &&
      mobileCoachLayout.width <= mobileCoachLayout.viewport &&
      mobileCoachLayout.height <= mobileCoachLayout.maxHeight,
    "mobile coach layout must fit: " + JSON.stringify(mobileCoachLayout));
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 1366, height: 900 });

    // The command palette must open, filter, and route through the existing app.
    await page.keyboard.press("Control+k");
    await page.locator(".smart-command-dialog").waitFor();
    await page.locator('[data-smart-input="command-search"]').fill("مكتبة الكلمات");
    await page.locator('.smart-command-list [data-command="open-library"]').click();
    await page.locator("#appView .page-title").filter({ hasText: "مكتبة الكلمات" }).waitFor();
  }

  const firstPage = await openApp({ seedLegacy: true });
  assert.equal(await firstPage.evaluate(() => window.MilaFSRS.directionForMode("typed-ar-he", "he-ar")), "ar-he");
  const purgeState = await firstPage.evaluate(() => {
    const keys = Object.keys(localStorage);
    const raw = localStorage.getItem("mila-yaelnet-studio-v3");
    const state = raw ? JSON.parse(raw) : null;
    return {
      resetMarker: localStorage.getItem("__mila_learning_reset_v4"),
      previousResetMarker: localStorage.getItem("__mila_learning_reset_v3"),
      preservedAuth: localStorage.getItem("supabase.auth.token"),
      staleAcademic: localStorage.getItem("mila-yaelnet-academic-v1"),
      staleAdaptive: localStorage.getItem("mila-yaelnet-adaptive-v1"),
      internalSyncKeys: keys.filter(key => key === "__mila_sync_meta_v1" || key === "__mila_sync_pending_v1" || key.startsWith("__mila_sync_account_backup_v1_")),
      progressCount: Object.keys(state?.progress || {}).length,
      extrasCount: (state?.extras || []).length,
      mistakesCount: (state?.mistakes || []).length,
      sessionsCount: (state?.sessions || []).length
    };
  });
  assert.equal(purgeState.resetMarker, "1");
  assert.equal(purgeState.previousResetMarker, null);
  assert.equal(purgeState.preservedAuth, "preserve-auth-session");
  assert.equal(purgeState.staleAcademic, null);
  assert.equal(purgeState.staleAdaptive, null);
  assert.deepEqual(purgeState.internalSyncKeys, []);
  assert.equal(purgeState.progressCount, 0);
  assert.equal(purgeState.extrasCount, 0);
  assert.equal(purgeState.mistakesCount, 0);
  assert.equal(purgeState.sessionsCount, 0);
  await assertSmartLearningDashboard(firstPage);
  await assertDictionaryWorkspace(firstPage);
  await firstPage.close();

  const secondPage = await openApp();
  await assertDictionaryWorkspace(secondPage);
  await secondPage.close();

  // Exercise the contextual reading lab end-to-end: parse a real Hebrew
  // passage, select a new term, persist its Arabic meaning and source context,
  // then launch the normal FSRS-backed practice session from that word.
  const readingPage = await openApp();
  await readingPage.locator('#mainNav button[data-view="reading-lab"]').click();
  await readingPage.locator("#appView .reading-lab-source").fill("אינטרפרטביליות מסייעת להבין מודלים. אינטרפרטביליות חשובה למחקר.");
  await readingPage.locator('[data-action="reading-lab-analyze"]').click();
  await readingPage.locator(".reading-lab-results").waitFor();
  await readingPage.locator(".reading-lab-source").fill("הקטע החדש אינו הקטע שנותח קודם.");
  await readingPage.locator(".reading-lab-stale").waitFor();
  assert.equal(await readingPage.locator(".reading-lab-results").count(), 0, "editing the source must remove stale candidate results");
  await readingPage.locator(".reading-lab-source").fill("אינטרפרטביליות מסייעת להבין מודלים. אינטרפרטביליות חשובה למחקר.");
  await readingPage.locator('[data-action="reading-lab-analyze"]').click();
  const readingCandidate = readingPage.locator('input[data-reading-select="אינטרפרטביליות"]');
  await readingCandidate.waitFor();
  await readingCandidate.check();
  await readingPage.locator('input[data-reading-meaning="אינטרפרטביליות"]').fill("قابلية التفسير");
  await readingPage.locator('[data-action="reading-lab-import"]').click();
  const importedReadingWord = await readingPage.evaluate(() => {
    const state = JSON.parse(localStorage.getItem(window.YaelStorage.STATE_KEY));
    return state.extras.find(word => word.he === "אינטרפרטביליות") || null;
  });
  assert.ok(importedReadingWord, "selected reading vocabulary must persist");
  assert.equal(importedReadingWord.ar, "قابلية التفسير");
  assert.match(importedReadingWord.notes, /אינטרפרטביליות/);
  await readingPage.locator('[data-action="reading-lab-practice"]').click();
  await readingPage.locator("#appView .session-controls").first().waitFor();
  await readingPage.locator('[data-action="exit-session"]').click();
  await readingPage.close();

  // Exercise the actual responsive layout at phone, tablet, laptop, and wide
  // desktop widths. Assert document-level overflow, not just the app container.
  const responsivePage = await openApp();
  await responsivePage.locator("#adaptiveNavButton").click();
  await responsivePage.locator("#appView .adaptive-page").waitFor();
  const adaptiveViewports = [
    { width: 360, height: 800 },
    { width: 390, height: 844 },
    { width: 768, height: 1024 },
    { width: 1366, height: 900 },
    { width: 1920, height: 1080 }
  ];
  for (const viewport of adaptiveViewports) {
    await responsivePage.setViewportSize(viewport);
    const homeLayout = await responsivePage.evaluate(() => {
      const rect = element => {
        const r = element.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
      };
      const overlaps = selector => {
        const nodes = [...document.querySelectorAll(selector)].filter(node => {
          const r = node.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        });
        for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
          const a = rect(nodes[i]), b = rect(nodes[j]);
          if (a.left < b.right - 1 && a.right > b.left + 1 &&
              a.top < b.bottom - 1 && a.bottom > b.top + 1) return true;
        }
        return false;
      };
      return {
        viewport: document.documentElement.clientWidth,
        document: document.documentElement.scrollWidth,
        body: document.body.scrollWidth,
        cards: overlaps(".adaptive-direction-card"),
        headings: overlaps(".adaptive-mode-heading > div, .adaptive-mode-heading > .adaptive-mode-tag"),
        pageHeader: overlaps(".adaptive-heading > div, .adaptive-heading > .adaptive-button"),
        footer: overlaps(".adaptive-footer-note > span")
      };
    });
    assert.ok(homeLayout.document <= homeLayout.viewport + 1 && homeLayout.body <= homeLayout.viewport + 1,
      "adaptive home overflow at " + viewport.width + "px: " + JSON.stringify(homeLayout));
    for (const key of ["cards", "headings", "pageHeader", "footer"]) {
      assert.equal(homeLayout[key], false, "adaptive home " + key + " overlap at " + viewport.width + "px");
    }
  }
  await responsivePage.locator('#appView [data-adaptive-mode="multiple-choice"][data-adaptive-start="he-ar"]').click();
  await responsivePage.locator("#appView .adaptive-choice").nth(0).click();
  await responsivePage.locator("#appView .adaptive-retention-field").waitFor();
  assert.equal(await responsivePage.locator("#appView .adaptive-feedback").count(), 0);
  for (const viewport of adaptiveViewports) {
    await responsivePage.setViewportSize(viewport);
    await responsivePage.locator("#appView .adaptive-page").waitFor();
    const dimensions = await responsivePage.evaluate(() => {
      const rect = element => {
        const r = element.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
      };
      const overlaps = selector => {
        const nodes = [...document.querySelectorAll(selector)].filter(node => {
          const r = node.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        });
        for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
          const a = rect(nodes[i]), b = rect(nodes[j]);
          if (a.left < b.right - 1 && a.right > b.left + 1 &&
              a.top < b.bottom - 1 && a.bottom > b.top + 1) return true;
        }
        return false;
      };
      return {
        viewport: document.documentElement.clientWidth,
        document: document.documentElement.scrollWidth,
        body: document.body.scrollWidth,
        cardOverlap: overlaps(".adaptive-direction-card"),
        actionOverlap: overlaps(".adaptive-session-actions .adaptive-button"),
        retentionOverlap: overlaps(".adaptive-retention-options .adaptive-retention-option"),
        choiceOverlap: overlaps(".adaptive-choice")
      };
    });
    assert.ok(
      dimensions.document <= dimensions.viewport + 1 && dimensions.body <= dimensions.viewport + 1,
      "horizontal overflow at " + viewport.width + "px: " + JSON.stringify(dimensions)
    );
    assert.equal(dimensions.cardOverlap, false, "adaptive cards overlap at " + viewport.width + "px");
    assert.equal(dimensions.actionOverlap, false, "session actions overlap at " + viewport.width + "px");
    assert.equal(dimensions.retentionOverlap, false, "retention options overlap at " + viewport.width + "px");
    assert.equal(dimensions.choiceOverlap, false, "multiple-choice options overlap at " + viewport.width + "px");
  }
  await responsivePage.locator('#appView [data-adaptive-action="exit"]').click();
  await responsivePage.locator('#mainNav button[data-view="analytics"]').click();
  await responsivePage.locator("#appView .adaptive-retention-analytics").waitFor();
  const retentionAnalytics = await responsivePage.locator("#appView .adaptive-retention-analytics").innerText();
  assert.match(retentionAnalytics, /مدة التذكّر المبلّغ عنها/);
  assert.match(retentionAnalytics, /متوسط موعد FSRS-7 التالي/);
  assert.match(retentionAnalytics, /1–3 أيام/);

  // The hidden file input must accept a malformed JSON file and reject it
  // without opening the destructive restore confirmation or changing storage.
  await responsivePage.locator('#mainNav button[data-view="settings"]').click();
  await responsivePage.locator("#backupFile").waitFor({ state: "attached" });
  // Let the preceding adaptive session finish its own scheduled persistence
  // before taking the baseline snapshot for this independent backup test.
  await responsivePage.waitForTimeout(250);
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
  console.log("Mila platform " + browserName + " smoke test passed: learner-data isolation, full 1,400-word catalogue, FSRS-7 short-term learning, bidirectional adaptive MCQ, optional retention telemetry, and responsive adaptive layouts.");
} finally {
  await browser.close();
  await new Promise(resolveClose => server.close(resolveClose));
}
