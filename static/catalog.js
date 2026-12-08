(function attachCatalog(root) {
  "use strict";
  const stages = [];
  const api = Object.freeze({
    stages,
    officialWords: () => []
  });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.YaelCatalog = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
