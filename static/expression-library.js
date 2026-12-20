"use strict";

function failure(code, message, details = {}) {
  return { ok: false, error: { code, message, ...details } };
}

function isPlainRecord(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function readRecord(value, allowedKeys, requiredKeys, label) {
  if (!isPlainRecord(value)) return { ok: false, error: failure("invalid-input", `${label} must be a plain object.`) };
  const result = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string" || key === "__proto__" || key === "prototype" || key === "constructor") {
      return { ok: false, error: failure("unsafe-input", `${label} contains a forbidden property.`) };
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !Object.hasOwn(descriptor, "value") || descriptor.enumerable !== true) {
      return { ok: false, error: failure("invalid-input", `${label}.${key} must be an enumerable data property.`) };
    }
    if (!allowedKeys.includes(key)) return { ok: false, error: failure("unknown-field", `${label}.${key} is not supported.`) };
    result[key] = descriptor.value;
  }
  for (const key of requiredKeys) {
    if (!Object.hasOwn(result, key)) return { ok: false, error: failure("missing-field", `${label}.${key} is required.`) };
  }
  return { ok: true, value: result };
}

function createExpressionLibrary(options = {}) {
  const storage = options.storage ?? null;
  let modulesPromise;
  function modules() {
    if (!modulesPromise) modulesPromise = Promise.all([
      import("./expression-model.mjs"),
      import("./expression-parser.mjs"),
      import("./expression-memory.mjs?v=1")
    ]).then(([model, parser, memory]) => ({ model, parser, memory }));
    return modulesPromise;
  }

  function getNow(model) {
    let value;
    try { value = typeof options.now === "function" ? options.now() : options.now ?? new Date().toISOString(); }
    catch { return { ok: false, error: failure("invalid-clock", "The expression library clock failed.") }; }
    if (!model.isValidTimestamp(value)) return { ok: false, error: failure("invalid-clock", "The expression library clock must return a canonical UTC timestamp.") };
    return { ok: true, value };
  }

  async function run(callback) {
    if (!storage) return failure("storage-unavailable", "An expression storage instance is required.");
    try {
      const loaded = await modules();
      return await callback(loaded.model, loaded.parser, loaded.memory);
    } catch {
      return failure("library-operation-failed", "Expression library operation failed safely.");
    }
  }

  function validRevision(value) {
    return Number.isSafeInteger(value) && value >= 0;
  }

  async function readCurrent(model) {
    const state = await storage.getState();
    if (!state.ok) return state;
    const validated = model.validateLibrary(state.library);
    if (!validated.ok) return failure("corrupt-library", "Local expression library failed validation.", { validation: validated.errors });
    return { ...state, library: validated.value };
  }

  async function prepareExpression(input, model) {
    const checked = model.validateExpression(input);
    if (checked.ok) return { ok: true, expression: checked.value };
    const optionsRecord = readRecord(input,
      ["schemaVersion", "id", "title", "paragraphs", "paragraphOrder", "createdAt", "updatedAt", "now", "limits"],
      ["paragraphs"], "expression");
    if (!optionsRecord.ok) return failure("invalid-expression", "Expression input failed domain validation.", { validation: checked.errors, cause: optionsRecord.error.error });
    try {
      const now = getNow(model);
      if (!now.ok) return now;
      const expression = model.createExpression({ ...optionsRecord.value, now: optionsRecord.value.now ?? now.value });
      return { ok: true, expression };
    } catch (cause) {
      return failure("invalid-expression", "Expression input failed domain validation.", { validation: cause.validation?.errors ?? checked.errors });
    }
  }

  async function getState() {
    if (!storage || typeof storage.getState !== "function") return failure("storage-unavailable", "Expression storage is unavailable.");
    try { return await storage.getState(); }
    catch { return failure("storage-error", "Expression storage could not be read."); }
  }

  const api = {
    storage,

    initialize() {
      if (!storage || typeof storage.initialize !== "function") return Promise.resolve(failure("storage-unavailable", "Expression storage is unavailable."));
      return storage.initialize().catch(() => failure("storage-error", "Expression storage could not be initialized."));
    },

    getState,

    async list() {
      if (!storage || typeof storage.listExpressions !== "function") return failure("storage-unavailable", "Expression storage is unavailable.");
      try { return await storage.listExpressions(); }
      catch { return failure("storage-error", "Expression library could not be listed."); }
    },

    async get(expressionId) {
      if (!storage || typeof storage.getExpression !== "function") return failure("storage-unavailable", "Expression storage is unavailable.");
      try { return await storage.getExpression(expressionId); }
      catch { return failure("storage-error", "Expression could not be opened."); }
    },

    create(input) {
      return run(async model => {
        const prepared = await prepareExpression(input, model);
        if (!prepared.ok) return prepared;
        // Creation is an insert into the latest library, not an edit of a
        // previously observed snapshot. The storage queue performs the unique-ID
        // check and mutation together, avoiding a read-then-write revision race.
        return storage.createExpression(prepared.expression);
      });
    },

    update(expressionId, patch, updateOptions = {}) {
      return run(async (model, parser) => {
        if (!model.isUuid(expressionId)) return failure("invalid-id", "Expression ID must be a UUID v4.");
        const patchResult = readRecord(patch, ["title", "paragraphs", "paragraphOrder"], [], "update");
        if (!patchResult.ok) return patchResult.error;
        if (Object.keys(patchResult.value).length === 0) return failure("empty-update", "At least one expression field must be changed.");
        const optionResult = readRecord(updateOptions, ["expectedRevision"], [], "updateOptions");
        if (!optionResult.ok) return optionResult.error;
        if (!Object.hasOwn(optionResult.value, "expectedRevision")) return failure("expected-revision-required", "Update requires the revision read with the expression.");
        if (!validRevision(optionResult.value.expectedRevision)) return failure("invalid-revision", "expectedRevision must be a nonnegative safe integer.");

        const state = await readCurrent(model);
        if (!state.ok) return state;
        if (Object.hasOwn(optionResult.value, "expectedRevision") && optionResult.value.expectedRevision !== state.revision) {
          return failure("revision-conflict", "Library changed since the expression was read.", { currentRevision: state.revision });
        }
        const current = state.library.expressions.find(item => item.id === expressionId);
        if (!current) return failure("not-found", "Expression does not exist.");
        const oldParagraphs = current.paragraphOrder.map(id => current.paragraphsById[id]);
        let paragraphs = Object.hasOwn(patchResult.value, "paragraphs") ? patchResult.value.paragraphs : oldParagraphs;
        if (!Array.isArray(paragraphs)) return failure("invalid-paragraphs", "paragraphs must be an array of validated paragraph records.");
        try {
          paragraphs = parser.assignExistingParagraphIds(paragraphs, oldParagraphs);
          if (Object.hasOwn(patchResult.value, "paragraphOrder")) {
            const reordered = parser.reorderParagraphs(paragraphs, patchResult.value.paragraphOrder);
            if (!reordered.ok) return failure("invalid-paragraph-order", "paragraphOrder must be a complete unique paragraph permutation.", { validation: reordered.errors });
            paragraphs = reordered.paragraphs;
          }
          const timestamp = getNow(model);
          if (!timestamp.ok) return timestamp;
          const reconciled = model.reconcileExpressionParagraphs(current, paragraphs, { updatedAt: timestamp.value });
          const next = {
            ...reconciled,
            title: Object.hasOwn(patchResult.value, "title") ? patchResult.value.title : current.title
          };
          const validation = model.validateExpression(next);
          if (!validation.ok) return failure("invalid-update", "Expression edit failed domain validation.", { validation: validation.errors });
          return storage.updateExpression(validation.value, { expectedRevision: state.revision });
        } catch (cause) {
          return failure("invalid-update", "Expression edit could not be reconciled safely.", { validation: cause.validation?.errors });
        }
      });
    },

    updateMemory(expressionId, patch, updateOptions = {}) {
      return run(async (model, parser, memory) => {
        if (!model.isUuid(expressionId)) return failure("invalid-id", "Expression ID must be a UUID v4.");
        const patchResult = readRecord(patch, ["personalHint", "status", "rating"], [], "memoryUpdate");
        if (!patchResult.ok) return patchResult.error;
        if (Object.keys(patchResult.value).length === 0) return failure("empty-update", "At least one memory field must be changed.");
        if (Object.hasOwn(patchResult.value, "status") && Object.hasOwn(patchResult.value, "rating")) {
          return failure("invalid-memory-update", "A manual status change and a review rating cannot be combined.");
        }
        const optionResult = readRecord(updateOptions, ["expectedRevision"], ["expectedRevision"], "memoryUpdateOptions");
        if (!optionResult.ok) return optionResult.error;
        if (!validRevision(optionResult.value.expectedRevision)) return failure("invalid-revision", "expectedRevision must be a nonnegative safe integer.");
        const state = await readCurrent(model);
        if (!state.ok) return state;
        if (state.revision !== optionResult.value.expectedRevision) return failure("revision-conflict", "Library changed since the expression was read.", { currentRevision: state.revision });
        const current = state.library.expressions.find(item => item.id === expressionId);
        if (!current) return failure("not-found", "Expression does not exist.");
        const timestamp = getNow(model);
        if (!timestamp.ok) return timestamp;
        try {
          let nextMemory = { ...current.memory };
          if (Object.hasOwn(patchResult.value, "personalHint")) {
            const hint = patchResult.value.personalHint;
            if (typeof hint !== "string" || hint.length > 500) return failure("invalid-personal-hint", "Personal hint must be text up to 500 characters.");
            nextMemory.personalHint = hint;
          }
          if (Object.hasOwn(patchResult.value, "status")) nextMemory = memory.setReviewStatus(nextMemory, patchResult.value.status);
          if (Object.hasOwn(patchResult.value, "rating")) nextMemory = memory.scheduleReview(nextMemory, patchResult.value.rating, timestamp.value);
          const updated = model.updateExpressionMemory(current, nextMemory, timestamp.value);
          const checked = model.validateExpression(updated);
          if (!checked.ok) return failure("invalid-memory-update", "Expression memory metadata failed validation.", { validation: checked.errors });
          return storage.updateExpression(checked.value, { expectedRevision: state.revision });
        } catch (cause) {
          return failure("invalid-memory-update", "Expression memory metadata could not be updated safely.", { message: cause.message });
        }
      });
    },

    completeParagraphs(expressionId, paragraphIds, completionOptions = {}) {
      return run(async model => {
        if (!model.isUuid(expressionId)) return failure("invalid-id", "Expression ID must be a UUID v4.");
        if (!Array.isArray(paragraphIds) || paragraphIds.length === 0 || new Set(paragraphIds).size !== paragraphIds.length) {
          return failure("invalid-completion", "A unique nonempty paragraph ID list is required.");
        }
        const optionResult = readRecord(completionOptions, ["expectedRevision"], ["expectedRevision"], "completionOptions");
        if (!optionResult.ok) return optionResult.error;
        if (!validRevision(optionResult.value.expectedRevision)) return failure("invalid-revision", "expectedRevision must be a nonnegative safe integer.");
        const state = await readCurrent(model);
        if (!state.ok) return state;
        if (state.revision !== optionResult.value.expectedRevision) return failure("revision-conflict", "Library changed since the expression was read.", { currentRevision: state.revision });
        const current = state.library.expressions.find(item => item.id === expressionId);
        if (!current) return failure("not-found", "Expression does not exist.");
        if (paragraphIds.some(id => !Object.hasOwn(current.paragraphsById, id))) return failure("not-found", "Completion references a missing paragraph.");
        const timestamp = getNow(model);
        if (!timestamp.ok) return timestamp;
        let completed = current;
        try {
          for (const paragraphId of paragraphIds) completed = model.completeParagraph(completed, paragraphId, timestamp.value);
          const checked = model.validateExpression(completed);
          if (!checked.ok) return failure("invalid-completion", "Paragraph progress failed domain validation.", { validation: checked.errors });
          return storage.updateExpression(checked.value, { expectedRevision: state.revision });
        } catch (cause) {
          return failure("invalid-completion", "Paragraph progress could not be recorded.", { validation: cause.validation?.errors });
        }
      });
    },

    delete(expressionId, deleteOptions = {}) {
      return run(async model => {
        if (!model.isUuid(expressionId)) return failure("invalid-id", "Expression ID must be a UUID v4.");
        const optionResult = readRecord(deleteOptions, ["expectedRevision"], [], "deleteOptions");
        if (!optionResult.ok) return optionResult.error;
        if (!Object.hasOwn(optionResult.value, "expectedRevision")) return failure("expected-revision-required", "Delete requires the revision read with the expression.");
        const state = await readCurrent(model);
        if (!state.ok) return state;
        if (Object.hasOwn(optionResult.value, "expectedRevision") && optionResult.value.expectedRevision !== state.revision) return failure("revision-conflict", "Library changed since the expression was read.", { currentRevision: state.revision });
        return storage.deleteExpression(expressionId, { expectedRevision: state.revision });
      });
    },

    restore(expressionId, restoreOptions = {}) {
      return run(async model => {
        if (!model.isUuid(expressionId)) return failure("invalid-id", "Expression ID must be a UUID v4.");
        const optionResult = readRecord(restoreOptions, ["expectedRevision"], [], "restoreOptions");
        if (!optionResult.ok) return optionResult.error;
        if (!Object.hasOwn(optionResult.value, "expectedRevision")) return failure("expected-revision-required", "Restore requires the revision read with the deleted expression.");
        const state = await readCurrent(model);
        if (!state.ok) return state;
        if (Object.hasOwn(optionResult.value, "expectedRevision") && optionResult.value.expectedRevision !== state.revision) return failure("revision-conflict", "Library changed since the expression was read.", { currentRevision: state.revision });
        return storage.restoreExpression(expressionId, { expectedRevision: state.revision });
      });
    },

    async listDeleted() {
      if (!storage || typeof storage.listDeleted !== "function") return failure("storage-unavailable", "Expression storage is unavailable.");
      try { return await storage.listDeleted(); }
      catch { return failure("storage-error", "Deleted expressions could not be listed."); }
    },

    async createBackup() {
      if (!storage || typeof storage.createBackup !== "function") return failure("storage-unavailable", "Expression storage is unavailable.");
      try { return await storage.createBackup(); }
      catch { return failure("storage-error", "Expression backup could not be created."); }
    },

    async restoreBackup(backup, restoreOptions = {}) {
      if (!storage || typeof storage.restoreBackup !== "function") return failure("storage-unavailable", "Expression storage is unavailable.");
      const optionResult = readRecord(restoreOptions, ["expectedRevision"], [], "restoreOptions");
      if (!optionResult.ok) return optionResult.error;
      try { return await storage.restoreBackup(backup, optionResult.value); }
      catch { return failure("storage-error", "Expression backup could not be restored."); }
    }
  };

  return api;
}

const api = { createExpressionLibrary };
if (typeof module !== "undefined" && module.exports) module.exports = api;
if (typeof globalThis !== "undefined") globalThis.MilaExpressionLibrary = api;
