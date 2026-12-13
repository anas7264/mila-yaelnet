(() => {
  "use strict";
  const catalog = globalThis.YaelCatalog;
  if (!catalog || !Array.isArray(catalog.stages)) {
    throw new Error("YaelCatalog must load before staged vocabulary.");
  }
  const meta = Object.freeze({
    stageCount: 0,
    candidateCount: 0,
    addedWordCount: 0,
    duplicateCount: 0,
    invalidCount: 0,
    duplicates: Object.freeze([]),
    invalidRows: Object.freeze([])
  });
  const academicMeta = Object.freeze({
    stageCount: 0,
    rawTermCount: 0,
    addedWordCount: 0,
    mergedTermCount: 0,
    invalidCount: 0,
    mergedTerms: Object.freeze([]),
    invalidTerms: Object.freeze([])
  });
  globalThis.YaelAdditionalStagesMeta = meta;
  globalThis.YaelAcademicStagesMeta = academicMeta;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      stages: Object.freeze([]),
      academicStages: Object.freeze([]),
      meta,
      academicMeta
    };
  }
})();
