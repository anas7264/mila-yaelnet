(function attachCatalog(root) {
  "use strict";

  const DATA_URL = "/static/catalog-data.json?v=1";

  function buildCatalog(data) {
    if (!data || !Array.isArray(data.words) || !Array.isArray(data.stages)) {
      throw new TypeError("Official YAEL vocabulary data is malformed.");
    }

    const rawWords = data.words;
    const rawStages = data.stages;
    if (rawWords.length !== 1400 || new Set(rawWords.map(word => word?.id)).size !== 1400) {
      throw new Error("Official YAEL vocabulary integrity check failed.");
    }

    for (const word of rawWords) {
      if (!word?.he || !word?.ar || !word?.exampleHe || !word?.exampleAr || !word?.partOfSpeech || !word?.stageId) {
        throw new Error("Incomplete official word: " + (word?.id || "unknown"));
      }
      const partOfSpeech = word.partOfSpeech;
      word.category = partOfSpeech.includes("פועל") ? "الأفعال"
        : partOfSpeech.includes("שם עצם") ? "الأسماء"
        : partOfSpeech.includes("שם תואר") ? "الصفات"
        : partOfSpeech.includes("תואר הפועל") ? "الظروف"
        : partOfSpeech.includes("מילת קישור") || partOfSpeech.includes("מילת יחס") ? "أدوات الربط وحروف الجر"
        : partOfSpeech.includes("ביטוי") || partOfSpeech.includes("צירוף") || partOfSpeech.includes("ניב") ? "التعابير والتراكيب"
        : "أدوات لغوية متنوعة";
      Object.freeze(word);
    }

    const allWords = Object.freeze(rawWords);
    const allStages = Object.freeze(rawStages.map(stage => Object.freeze(stage)));
    const metadata = Object.freeze({
      source: data.metadata?.source || "SkillUp YAELNET PDF",
      sourceRecords: 1400,
      wordCount: allWords.length,
      stageCount: allStages.length,
      recordsWithRoot: 1088,
      uniqueRoots: 533
    });
    const api = Object.freeze({
      stages: allStages,
      officialWords: () => allWords,
      metadata
    });
    if (root) root.YaelCatalog = api;
    return api;
  }

  // Node-based tests keep a synchronous CommonJS entry point. Browsers fetch
  // the same validated JSON asset so the JavaScript parser never compiles the
  // complete 1,400-record vocabulary as executable source.
  if (typeof module !== "undefined" && module.exports) {
    const data = require("./catalog-data.json");
    module.exports = buildCatalog(data);
    return;
  }

  // Browser-integration tests may seed the catalog synchronously to exercise
  // legacy script consumers without introducing a fake blocking XHR.
  if (root?.YaelCatalog) {
    root.MilaCatalogReady = Promise.resolve(root.YaelCatalog);
    return;
  }

  root.MilaCatalogReady = fetch(DATA_URL, { credentials: "same-origin", cache: "force-cache" })
    .then(response => {
      if (!response.ok) throw new Error("Vocabulary data request failed: HTTP " + response.status);
      return response.json();
    })
    .then(buildCatalog)
    .catch(error => {
      root.MilaCatalogError = error;
      console.error("Mila vocabulary data could not be loaded.", error);
      throw error;
    });
})(typeof globalThis !== "undefined" ? globalThis : this);
