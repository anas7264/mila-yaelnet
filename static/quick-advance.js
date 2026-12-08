(function attachMilaQuickAdvance(root) {
  "use strict";

  const DELAY_MS = 750;

  function create(options = {}) {
    const scheduleTimeout = typeof options.setTimeout === "function"
      ? options.setTimeout
      : root.setTimeout.bind(root);
    const cancelTimeout = typeof options.clearTimeout === "function"
      ? options.clearTimeout
      : root.clearTimeout.bind(root);
    let handle = null;
    let generation = 0;

    function cancel() {
      generation += 1;
      if (handle !== null) cancelTimeout(handle);
      handle = null;
    }

    function schedule({ correct, isCurrent, advance } = {}) {
      cancel();
      if (correct !== true || typeof isCurrent !== "function" || typeof advance !== "function") return false;
      const token = generation;
      handle = scheduleTimeout(() => {
        if (token !== generation) return;
        handle = null;
        if (isCurrent()) advance();
      }, DELAY_MS);
      return true;
    }

    return Object.freeze({
      schedule,
      cancel,
      get pending() { return handle !== null; }
    });
  }

  const api = Object.freeze({ DELAY_MS, create });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.MilaQuickAdvance = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
