(function attachAcademicStageData(root) {
  "use strict";
  const groups = Object.freeze([]);
  const terms = Object.freeze([]);
  const api = Object.freeze({ groups, terms });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    root.YaelAcademicGroups = groups;
    root.YaelAcademicTerms = terms;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
