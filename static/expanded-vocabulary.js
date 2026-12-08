(function attachExpandedVocabulary(root) {
  "use strict";
  const groups = Object.freeze([]);
  const terms = Object.freeze([]);
  function merge(baseWords = []) {
    return Array.isArray(baseWords) ? baseWords.slice() : [];
  }
  const api = Object.freeze({ groups, terms, rawCount: 0, merge });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.YaelExpandedVocabulary = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
