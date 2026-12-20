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
  ".svg": "image/svg+xml"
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
      response.end(JSON.stringify({ name: "Mila YAELNet Offline Test", short_name: "Mila", start_url: "/", display: "standalone" }));
      return;
    }
    if (pathname === "/health") {
      response.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      response.end(JSON.stringify({ ok: true }));
      return;
    }
    if (pathname === "/sw.js") pathname = "/static/sw.js";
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
      "cache-control": "no-store",
      ...(pathname === "/static/sw.js" ? { "service-worker-allowed": "/" } : {})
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
  const baseUrl = "http://127.0.0.1:" + address.port;
  const context = await browser.newContext({
    serviceWorkers: "allow",
    viewport: { width: 1366, height: 900 }
  });

  const onlinePage = await context.newPage();
  const optionalModuleRequests = [];
  const optionalModulePaths = new Set([
    "/static/reading-lab.mjs",
    "/static/expression-storage.js",
    "/static/expression-library.js",
    "/static/expression-session.js",
    "/static/expression-memory.mjs",
    "/static/expression-ui.js"
  ]);
  onlinePage.on("request", request => {
    if (optionalModulePaths.has(new URL(request.url()).pathname)) {
      optionalModuleRequests.push(new URL(request.url()).pathname);
    }
  });
  onlinePage.on("pageerror", error => pageErrors.push("online: " + error.message));
  await onlinePage.goto(baseUrl + "/", { waitUntil: "domcontentloaded" });
  await onlinePage.waitForFunction(() =>
    Boolean(window.MilaFSRSReady && window.MilaFSRS && document.querySelector("#appView .page-title")),
    undefined,
    { timeout: 60000 }
  );

  assert.deepEqual(optionalModuleRequests, [],
    "the dashboard's first load must not download the reading lab or expression workspace");
  await onlinePage.locator('#mainNav button[data-view="reading-lab"]').click();
  await onlinePage.locator("#appView .reading-lab-source").waitFor();
  assert.ok(optionalModuleRequests.includes("/static/reading-lab.mjs"),
    "reading-lab code must load only when its workspace is opened");

  await onlinePage.locator('#mainNav button[data-view="expressions"]').click();
  await onlinePage.waitForFunction(() => Boolean(window.MilaExpressionUI?.createExpressionUI));
  await onlinePage.locator("#appView .mila-expression-library").waitFor();
  for (const modulePath of [
    "/static/expression-storage.js",
    "/static/expression-library.js",
    "/static/expression-session.js",
    "/static/expression-memory.mjs",
    "/static/expression-ui.js"
  ]) {
    assert.ok(optionalModuleRequests.includes(modulePath), "expression module loaded on demand: " + modulePath);
  }

  // Exercise the real expression editor and its local-first lifecycle in a
  // fresh, isolated browser context. This does not sign in or touch user data.
  const qaTitle = "MILA_QA_TEMP_20261220";
  const editedTitle = qaTitle + "_EDITED";
  const duplicateTitle = editedTitle + " — نسخة";
  await onlinePage.locator('.mila-expression-toolbar [data-action="expression-new"]').click();
  await onlinePage.locator('#expression-title').fill(qaTitle);
  await onlinePage.locator('#expression-pasted-text').fill("פתיחה זמנית לבדיקה\nפסקת גוף זמנית לבדיקה\nסיום זמני לבדיקה");
  await onlinePage.locator('[data-action="expression-parse-paste"]').click();
  assert.equal(await onlinePage.locator(".mila-expression-paragraph-edit").count(), 3,
    "pasted text must be split into three previewed paragraphs");
  await onlinePage.locator('#expression-create-form button[type="submit"]').click();
  await onlinePage.locator("#appView .mila-expression-detail-paragraph").first().waitFor();
  assert.equal(await onlinePage.locator("#appView h1").first().textContent(), qaTitle,
    "new expression must open after save");

  await onlinePage.locator('[data-action="expression-back-to-library"]').click();
  const createdCard = onlinePage.locator(".mila-expression-card").filter({ hasText: qaTitle });
  await createdCard.waitFor();
  const originalId = await createdCard.locator('[data-action="expression-edit"]').getAttribute("data-expression-id");
  assert.ok(originalId, "saved expression must have a stable ID");

  // A page reload must keep the locally saved expression in this isolated guest scope.
  await onlinePage.reload({ waitUntil: "domcontentloaded" });
  await onlinePage.waitForFunction(() =>
    Boolean(window.MilaFSRSReady && window.MilaFSRS && document.querySelector("#appView .page-title")),
    undefined,
    { timeout: 60000 }
  );
  await onlinePage.locator('#mainNav button[data-view="expressions"]').click();
  const reloadedCard = onlinePage.locator(".mila-expression-card").filter({ hasText: qaTitle });
  await reloadedCard.waitFor();

  await reloadedCard.locator('[data-action="expression-edit"]').click();
  await onlinePage.locator("#expression-title").fill(editedTitle);
  await onlinePage.locator('#expression-edit-form button[type="submit"]').click();
  await onlinePage.locator("#appView .mila-expression-detail-paragraph").first().waitFor();
  assert.equal(await onlinePage.locator("#appView h1").first().textContent(), editedTitle,
    "editing an expression must persist its updated title");
  await onlinePage.locator('[data-action="expression-back-to-library"]').click();

  const editedCard = onlinePage.locator(".mila-expression-card").filter({ hasText: editedTitle });
  await editedCard.waitFor();
  await editedCard.locator('[data-action="expression-duplicate"]').click();
  await onlinePage.locator("#appView .mila-expression-detail-paragraph").first().waitFor();
  assert.equal(await onlinePage.locator("#appView h1").first().textContent(), duplicateTitle,
    "duplicating an expression must create an independent copy");
  const duplicateId = await onlinePage.locator('#appView [data-action="expression-edit"]').first().getAttribute("data-expression-id");
  assert.ok(duplicateId && duplicateId !== originalId, "duplicate must have a different stable identity");
  await onlinePage.locator('[data-action="expression-back-to-library"]').click();

  onlinePage.on("dialog", dialog => dialog.accept());
  const duplicateCard = onlinePage.locator(".mila-expression-card").filter({ hasText: duplicateTitle });
  await duplicateCard.locator('[data-action="expression-delete"]').click();
  const deletedDetails = onlinePage.locator(".mila-expression-deleted");
  await deletedDetails.locator("summary").click();
  const restoreDuplicate = deletedDetails.locator('[data-action="expression-restore"][data-expression-id="' + duplicateId + '"]');
  await restoreDuplicate.waitFor();
  await restoreDuplicate.click();
  await onlinePage.locator("#appView .mila-expression-detail-paragraph").first().waitFor();
  assert.equal(await onlinePage.locator("#appView h1").first().textContent(), duplicateTitle,
    "restoring a deleted expression must retain its content");
  await onlinePage.locator('[data-action="expression-back-to-library"]').click();

  // Clean up only the two temporary QA records in this disposable browser context.
  async function deleteAndWaitForRemoval(expressionId) {
    await onlinePage.locator('[data-action="expression-delete"][data-expression-id="' + expressionId + '"]').click();
    await onlinePage.waitForFunction(id =>
      !Array.from(document.querySelectorAll("#appView .mila-expression-card [data-action='expression-delete']"))
        .some(button => button.dataset.expressionId === id),
    expressionId);
  }
  await deleteAndWaitForRemoval(duplicateId);
  await deleteAndWaitForRemoval(originalId);
  const remainingCards = await onlinePage.locator(".mila-expression-card").evaluateAll(cards =>
    cards.map(card => ({ title: card.querySelector("h2")?.textContent || "", id: card.querySelector('[data-action="expression-delete"]')?.dataset.expressionId || "" }))
  );
  assert.deepEqual(remainingCards, [], "temporary QA expressions must be absent from active library");
  await deletedDetails.locator("summary").click();
  assert.equal(await deletedDetails.locator('[data-action="expression-restore"]').count(), 2,
    "both temporary QA expressions should remain recoverable in the deleted archive");

  // Two independent application instances emulate two tabs sharing the same
  // guest localStorage. Their creates must serialize through navigator.locks.
  assert.equal(await onlinePage.evaluate(() => Boolean(navigator.locks?.request)), true,
    "Chromium must expose Web Locks in the secure local test origin");
  const secondTab = await context.newPage();
  secondTab.on("pageerror", error => pageErrors.push("second-tab: " + error.message));
  await secondTab.goto(baseUrl + "/", { waitUntil: "domcontentloaded" });
  await secondTab.waitForFunction(() =>
    Boolean(window.MilaFSRSReady && window.MilaFSRS && document.querySelector("#appView .page-title")),
    undefined,
    { timeout: 60000 }
  );
  await secondTab.locator('#mainNav button[data-view="expressions"]').click();
  await secondTab.locator("#appView .mila-expression-library").waitFor();

  async function prepareTabExpression(page, title) {
    await page.locator('.mila-expression-toolbar [data-action="expression-new"]').click();
    await page.locator("#expression-title").fill(title);
    await page.locator("#expression-pasted-text").fill(`مقدمة ${title}\nمتن ${title}\nخاتمة ${title}`);
    await page.locator('[data-action="expression-parse-paste"]').click();
    assert.equal(await page.locator(".mila-expression-paragraph-edit").count(), 3);
  }
  const tabATitle = "MILA_QA_TAB_A_20261220";
  const tabBTitle = "MILA_QA_TAB_B_20261220";
  await Promise.all([
    prepareTabExpression(onlinePage, tabATitle),
    prepareTabExpression(secondTab, tabBTitle)
  ]);
  await Promise.all([
    onlinePage.locator('#expression-create-form button[type="submit"]').click(),
    secondTab.locator('#expression-create-form button[type="submit"]').click()
  ]);
  await Promise.all([
    onlinePage.locator("#appView .mila-expression-detail-paragraph").first().waitFor(),
    secondTab.locator("#appView .mila-expression-detail-paragraph").first().waitFor()
  ]);

  // Reload both views to prove both records reached the shared durable snapshot.
  await Promise.all([
    onlinePage.reload({ waitUntil: "domcontentloaded" }),
    secondTab.reload({ waitUntil: "domcontentloaded" })
  ]);
  await Promise.all([
    onlinePage.waitForFunction(() =>
      Boolean(window.MilaFSRSReady && window.MilaFSRS && document.querySelector("#appView .page-title")),
      undefined, { timeout: 60000 }
    ),
    secondTab.waitForFunction(() =>
      Boolean(window.MilaFSRSReady && window.MilaFSRS && document.querySelector("#appView .page-title")),
      undefined, { timeout: 60000 }
    )
  ]);
  await Promise.all([
    onlinePage.locator('#mainNav button[data-view="expressions"]').click(),
    secondTab.locator('#mainNav button[data-view="expressions"]').click()
  ]);
  const tabACard = onlinePage.locator(".mila-expression-card").filter({ hasText: tabATitle });
  const tabBCard = onlinePage.locator(".mila-expression-card").filter({ hasText: tabBTitle });
  const secondTabACard = secondTab.locator(".mila-expression-card").filter({ hasText: tabATitle });
  const secondTabBCard = secondTab.locator(".mila-expression-card").filter({ hasText: tabBTitle });
  await Promise.all([tabACard.waitFor(), tabBCard.waitFor(), secondTabACard.waitFor(), secondTabBCard.waitFor()]);
  assert.equal(await onlinePage.locator(".mila-expression-card").count(), 2,
    "both concurrent tab-created expressions must be present in the shared library");

  // Remove only the two additional QA records before closing the isolated context.
  const tabACardAgain = onlinePage.locator(".mila-expression-card").filter({ hasText: tabATitle });
  const tabBCardAgain = onlinePage.locator(".mila-expression-card").filter({ hasText: tabBTitle });
  const tabAId = await tabACardAgain.locator('[data-action="expression-delete"]').getAttribute("data-expression-id");
  const tabBId = await tabBCardAgain.locator('[data-action="expression-delete"]').getAttribute("data-expression-id");
  assert.ok(tabAId && tabBId && tabAId !== tabBId, "each tab-created expression must have its own ID");
  await deleteAndWaitForRemoval(tabAId);
  await deleteAndWaitForRemoval(tabBId);
  await onlinePage.waitForFunction(() => document.querySelectorAll("#appView .mila-expression-card").length === 0);
  assert.equal(await onlinePage.locator(".mila-expression-card").count(), 0,
    "cross-tab QA records must be removed from the active test library");
  await secondTab.close();

  // Return to the initial view before checking PWA shell and theme contracts.
  await onlinePage.locator('#mainNav button[data-view="dashboard"]').click();
  await onlinePage.locator("#appView .dashboard-hero").waitFor();

  // Verify the production visual layer in a real browser, not only by checking
  // that the stylesheet exists in the repository.
  const desktopDesign = await onlinePage.evaluate(() => {
    const link = document.querySelector('link[href="/static/premium-design.css?v=2"]');
    const hero = document.querySelector(".dashboard-hero");
    const main = document.querySelector(".main-area");
    return {
      stylesheetLoaded: Boolean(link?.sheet),
      backgroundToken: getComputedStyle(document.documentElement).getPropertyValue("--bg").trim(),
      heroOrbAnimation: hero ? getComputedStyle(hero, "::after").animationName : "",
      ambientAnimation: main ? getComputedStyle(main, "::before").animationName : ""
    };
  });
  assert.equal(desktopDesign.stylesheetLoaded, true, "premium stylesheet must load in Chromium");
  assert.equal(desktopDesign.backgroundToken, "#f4f5f7", "premium theme tokens must be active");
  assert.equal(desktopDesign.heroOrbAnimation, "none", "dashboard pseudo-3D accents must not animate continuously");
  assert.equal(desktopDesign.ambientAnimation, "none", "ambient fixed objects must not consume compositor time");

  await onlinePage.setViewportSize({ width: 390, height: 844 });
  const mobileDesign = await onlinePage.evaluate(() => ({
    sidebarPosition: getComputedStyle(document.querySelector(".sidebar")).position,
    menuDisplay: getComputedStyle(document.querySelector("#mobileMenuButton")).display,
    appShellDisplay: getComputedStyle(document.querySelector(".app-shell")).display
  }));
  assert.equal(mobileDesign.sidebarPosition, "fixed", "mobile navigation must remain a slide-in drawer");
  assert.notEqual(mobileDesign.menuDisplay, "none", "mobile menu control must remain visible");
  assert.equal(mobileDesign.appShellDisplay, "block", "mobile shell must not stack a full-height desktop sidebar");
  await onlinePage.setViewportSize({ width: 1366, height: 900 });

  const registration = await onlinePage.evaluate(async () => {
    const ready = await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("service worker did not control the page")), 15000);
        navigator.serviceWorker.addEventListener("controllerchange", () => {
          clearTimeout(timer);
          resolve();
        }, { once: true });
      });
    }
    const cache = await caches.open("mila-yaelnet-v89");
    return {
      active: ready.active?.state,
      controlled: Boolean(navigator.serviceWorker.controller),
      shell: Boolean(await cache.match("/")),
      adapter: Boolean(await cache.match("/static/fsrs-engine.mjs?v=4")),
      runtime: Boolean(await cache.match("https://cdn.jsdelivr.net/npm/ts-fsrs@6.0.1/+esm")),
      app: Boolean(await cache.match("/static/app.js")),
      catalogue: Boolean(await cache.match("/static/catalog-data.json?v=1")),
      catalogueLoader: Boolean(await cache.match("/static/catalog.js?v=3")),
      readingLab: Boolean(await cache.match("/static/reading-lab.mjs?v=3")),
      smartCoach: Boolean(await cache.match("/static/smart-learning-ui.mjs?v=5")),
      premiumDesign: Boolean(await cache.match("/static/premium-design.css?v=2")),
      aiClient: Boolean(await cache.match("/static/ai-client.mjs?v=4"))
    };
  });

  assert.equal(registration.active, "activated");
  assert.equal(registration.controlled, true);
  assert.equal(registration.shell, true, "offline shell must be cached");
  assert.equal(registration.adapter, true, "pinned FSRS adapter must be cached");
  assert.equal(registration.runtime, true, "pinned FSRS CDN runtime must be cached");
  assert.equal(registration.app, true, "application entry point must be cached");
  assert.equal(registration.catalogue, true, "the full 1,400-word catalogue JSON must be cached");
  assert.equal(registration.catalogueLoader, true, "the lightweight catalogue loader must be cached");
  assert.equal(registration.readingLab, true, "contextual reading lab module must be cached for offline use");
  assert.equal(registration.smartCoach, true, "study coach must be cached as part of the offline shell");
  assert.equal(registration.premiumDesign, true, "premium visual layer must be available offline");
  assert.equal(registration.aiClient, true, "AI client fallback dispatcher must be cached offline");

  await context.setOffline(true);
  const offlinePage = await context.newPage();
  const offlineAIRequests = [];
  offlinePage.on("request", request => {
    if (new URL(request.url()).pathname === "/api/ai") offlineAIRequests.push(request.url());
  });
  offlinePage.on("pageerror", error => pageErrors.push("offline: " + error.message));
  await offlinePage.goto(baseUrl + "/", { waitUntil: "domcontentloaded" });
  await offlinePage.waitForFunction(() =>
    Boolean(window.MilaFSRSReady && window.MilaFSRS && document.querySelector("#appView .page-title")),
    undefined,
    { timeout: 60000 }
  );

  const offlineChecks = await offlinePage.evaluate(async () => {
    const [appResponse, catalogueResponse, adapterResponse, runtimeResponse] = await Promise.all([
      fetch("/static/app.js", { cache: "no-store" }),
      fetch("/static/catalog-data.json?v=1", { cache: "no-store" }),
      fetch("/static/fsrs-engine.mjs?v=4", { cache: "no-store" }),
      fetch("https://cdn.jsdelivr.net/npm/ts-fsrs@6.0.1/+esm", { cache: "no-store" })
    ]);
    return {
      onlineFlag: navigator.onLine,
      controlled: Boolean(navigator.serviceWorker.controller),
      appStatus: appResponse.status,
      catalogueStatus: catalogueResponse.status,
      adapterStatus: adapterResponse.status,
      runtimeStatus: runtimeResponse.status,
      heading: document.querySelector("#appView .page-title")?.innerText || "",
      hasFSRS: typeof window.MilaFSRS?.reviewCardState === "function"
    };
  });

  assert.equal(offlineChecks.onlineFlag, false);
  assert.equal(offlineChecks.controlled, true);
  assert.equal(offlineChecks.appStatus, 200);
  assert.equal(offlineChecks.catalogueStatus, 200, "full vocabulary catalogue must load offline");
  assert.equal(offlineChecks.adapterStatus, 200);
  assert.equal(offlineChecks.runtimeStatus, 200);
  assert.ok(offlineChecks.heading.length > 0, "application UI must render offline");
  assert.equal(offlineChecks.hasFSRS, true, "FSRS engine must initialize offline from its pinned cache");
  assert.equal(await offlinePage.locator(".smart-coach-dialog").count(), 0);
  await offlinePage.getByRole("button", { name: "افتح مساعد Mila الدراسي" }).click();
  await offlinePage.locator(".smart-coach-dialog").waitFor();
  assert.match(await offlinePage.locator(".smart-coach-dialog").innerText(), /مساعد Mila الدراسي/);
  await offlinePage.keyboard.press("Escape");
  assert.equal(await offlinePage.locator(".smart-coach-dialog").count(), 0, "study coach must open and close offline");

  // Essay review remains honest offline: it must not invent AI corrections,
  // persist the submitted essay, or attempt a provider request.
  await offlinePage.getByRole("button", { name: "افتح مساعد Mila الدراسي" }).click();
  await offlinePage.locator('[data-action="smart-coach-tab"][data-tab="essay"]').click();
  const offlineEssay = "אני אוהב ללמוד עברית כי השפה מעניינת וחשובה לעתיד.";
  await offlinePage.locator("#smartCoachEssay").fill(offlineEssay);
  await offlinePage.locator('[data-action="smart-coach-review-essay"]').click();
  await offlinePage.locator(".smart-coach-output").getByText(/هذه المهمة تحتاج إلى Gemini/).waitFor();
  await offlinePage.locator(".smart-coach-output").getByText(/أنت دون اتصال؛ لم نرسل نصك/).waitFor();
  const essayPersistence = await offlinePage.evaluate(essay =>
    Object.keys(localStorage).some(key => (localStorage.getItem(key) || "").includes(essay)),
  offlineEssay);
  assert.equal(essayPersistence, false, "essay review must not persist learner text");

  // Planning is also transient and must degrade safely without a Gemini call.
  await offlinePage.locator('[data-action="smart-coach-tab"][data-tab="plan"]').click();
  const offlineTopic = "האם כדאי ללמוד באוניברסיטה?";
  await offlinePage.locator("#smartCoachPlanTopic").fill(offlineTopic);
  await offlinePage.locator('[data-action="smart-coach-build-essay-plan"]').click();
  await offlinePage.locator(".smart-coach-output").getByText(/أنت دون اتصال؛ لم نرسل نصك/).waitFor();
  const planPersistence = await offlinePage.evaluate(topic =>
    Object.keys(localStorage).some(key => (localStorage.getItem(key) || "").includes(topic)),
  offlineTopic);
  assert.equal(planPersistence, false, "essay planning topic must not be persisted");

  assert.deepEqual(offlineAIRequests, [], "offline AI tasks must never call Gemini");
  await offlinePage.keyboard.press("Escape");
  assert.equal(await offlinePage.locator(".smart-coach-dialog").count(), 0,
    "essay-review dialog must close before navigating to another learning area");

  // The new reading-lab module must be available and usable without network.
  await offlinePage.locator('#mainNav button[data-view="reading-lab"]').click();
  const offlinePassage = "קוואזימטריצה מתארת מבנה מורכב. קוואזימטריצה דורשת בדיקה.";
  await offlinePage.locator("#appView .reading-lab-source").fill(offlinePassage);
  await offlinePage.locator('[data-action="reading-lab-analyze"]').click();
  await offlinePage.locator('[data-action="reading-lab-ai-quiz"]').click();
  await offlinePage.locator(".smart-coach-dialog").waitFor();
  await offlinePage.locator(".smart-coach-output").getByText(/أنت دون اتصال؛ لم نرسل نصك/).waitFor();
  assert.deepEqual(offlineAIRequests, [], "reading comprehension must not call Gemini offline");
  await offlinePage.keyboard.press("Escape");
  const offlineCandidate = offlinePage.locator('input[data-reading-select="קוואזימטריצה"]');
  await offlineCandidate.waitFor();
  await offlineCandidate.check();
  await offlinePage.locator('input[data-reading-meaning="קוואזימטריצה"]').fill("مصفوفة زائفة");
  await offlinePage.locator('[data-action="reading-lab-import"]').click();
  const offlineImported = await offlinePage.evaluate(() => {
    const state = JSON.parse(localStorage.getItem(window.YaelStorage.STATE_KEY));
    return state.extras.find(word => word.he === "קוואזימטריצה") || null;
  });
  assert.ok(offlineImported, "selected reading word must persist locally while offline");
  assert.equal(offlineImported.ar, "مصفوفة زائفة");
  assert.match(offlineImported.notes, /קוואזימטריצה/);

  // Expression modules are also deferred on first load, but remain available
  // from the service-worker cache when the learner opens that workspace offline.
  await offlinePage.locator('#mainNav button[data-view="expressions"]').click();
  await offlinePage.waitForFunction(() => Boolean(window.MilaExpressionUI?.createExpressionUI));
  await offlinePage.locator("#appView .mila-expression-library").waitFor();
  await offlinePage.locator('#mainNav button[data-view="reading-lab"]').click();
  await offlinePage.locator("#appView .reading-lab-source").waitFor();

  await offlinePage.locator('[data-action="reading-lab-practice"]').click();
  await offlinePage.locator("#appView .session-controls").first().waitFor();

  assert.deepEqual(pageErrors, [], "offline boot, reading import, and FSRS practice must not throw uncaught JavaScript exceptions");

  await context.close();
  console.log("PWA offline integration passed: service worker activation, shell/adapter/CDN cache verification, offline navigation, offline asset fetches, and FSRS initialization.");
} finally {
  await browser.close();
  await new Promise(resolveClose => server.close(resolveClose));
}
