"use strict";

const STORAGE_SCHEMA_VERSION = 1;
const BACKUP_SCHEMA_VERSION = 1;
const MAX_OUTBOX_BYTES = 8 * 1024 * 1024;
const MAX_PENDING_MUTATIONS = 1000;

// The scoped outbox is an ordered, append-only intent log for a later sync phase.
// `transaction` is a recoverable two-key write-ahead record; it must be recovered
// before a future sync worker reads `pending`. Mutation sequence numbers follow the
// local library revision. `archive` stores restorable local deletions, not attempts.

function isPlainRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function readRecord(value, allowedKeys, requiredKeys, path) {
  if (!isPlainRecord(value)) return { ok: false, error: error("invalid-object", `${path} must be a plain object.`) };
  const result = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string" || key === "__proto__" || key === "prototype" || key === "constructor") {
      return { ok: false, error: error("unsafe-key", `${path} contains a forbidden key.`) };
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !Object.hasOwn(descriptor, "value") || descriptor.enumerable !== true) {
      return { ok: false, error: error("invalid-property", `${path}.${key} must be an enumerable data property.`) };
    }
    if (allowedKeys && !allowedKeys.includes(key)) return { ok: false, error: error("unknown-field", `${path}.${key} is not supported.`) };
    result[key] = descriptor.value;
  }
  for (const key of requiredKeys) {
    if (!Object.hasOwn(result, key)) return { ok: false, error: error("missing-field", `${path}.${key} is required.`) };
  }
  return { ok: true, value: result };
}

function error(code, message, details = {}) {
  return { code, message, ...details };
}

function failure(code, message, details = {}) {
  return { ok: false, error: error(code, message, details) };
}

function success(details = {}) {
  return { ok: true, ...details };
}

function normalizeScope(input) {
  if (input === "guest" || (input && typeof input === "object" && input.kind === "guest")) {
    return { token: "guest" };
  }
  let userId;
  if (typeof input === "string" && input.startsWith("account:")) userId = input.slice("account:".length);
  else if (input && typeof input === "object" && input.kind === "account") userId = input.userId;
  if (typeof userId !== "string" || userId.trim().length === 0 || userId.length > 256) return null;
  return { token: `account:${encodeURIComponent(userId)}` };
}

function getDefaultStorage() {
  try { return globalThis.localStorage ?? null; }
  catch { return null; }
}

function quotaError(cause) {
  return Boolean(cause && (cause.name === "QuotaExceededError" || cause.name === "NS_ERROR_DOM_QUOTA_REACHED" || cause.code === 22 || cause.code === 1014));
}

function storageFailure(cause, action) {
  if (quotaError(cause)) return error("quota-exceeded", `Browser storage quota was exceeded while ${action}.`);
  return error("storage-error", `Browser storage failed while ${action}.`);
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function jsonSize(value) {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

function fingerprint(value) {
  const text = JSON.stringify(value);
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193) >>> 0;
    second = Math.imul(second ^ (code + index), 0x85ebca6b) >>> 0;
  }
  return `${first.toString(16).padStart(8, "0")}${second.toString(16).padStart(8, "0")}`;
}

function validTimestamp(model, value) {
  return model.isValidTimestamp(value);
}

function isSame(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function mutationKeys(operation) {
  if (operation === "replace-library") return ["id", "sequence", "operation", "createdAt", "library", "archive"];
  return ["id", "sequence", "operation", "expressionId", "createdAt", "expression"];
}

function validateArchive(input, model, path = "archive") {
  if (!Array.isArray(input)) return { ok: false, error: error("invalid-archive", `${path} must be an array.`) };
  const archive = [];
  const ids = new Set();
  for (let index = 0; index < input.length; index++) {
    const itemResult = readRecord(input[index], ["id", "deletedAt", "expression"], ["id", "deletedAt", "expression"], `${path}[${index}]`);
    if (!itemResult.ok) return itemResult;
    const item = itemResult.value;
    const validatedExpression = model.validateExpression(item.expression);
    if (!model.isUuid(item.id) || item.id !== item.expression?.id || !validTimestamp(model, item.deletedAt) || !validatedExpression.ok) {
      return { ok: false, error: error("invalid-archive-entry", `${path}[${index}] is invalid.`) };
    }
    if (ids.has(item.id)) return { ok: false, error: error("duplicate-archive-entry", `${path} contains duplicate expression IDs.`) };
    ids.add(item.id);
    archive.push({ id: item.id, deletedAt: item.deletedAt, expression: validatedExpression.value });
  }
  return { ok: true, value: archive };
}

function validateMutation(input, model, scope, path = "mutation") {
  const initial = readRecord(input, ["id", "sequence", "operation", "expressionId", "createdAt", "expression", "library", "archive"], ["id", "sequence", "operation", "createdAt"], path);
  if (!initial.ok) return initial;
  const mutation = initial.value;
  if (!model.isUuid(mutation.id) || !Number.isSafeInteger(mutation.sequence) || mutation.sequence < 1 || !validTimestamp(model, mutation.createdAt)) {
    return { ok: false, error: error("invalid-mutation", `${path} metadata is invalid.`) };
  }
  if (["upsert", "delete", "restore"].includes(mutation.operation)) {
    const exact = readRecord(input, mutationKeys(mutation.operation), mutationKeys(mutation.operation), path);
    if (!exact.ok) return exact;
    const checkedExpression = model.validateExpression(mutation.expression);
    if (!model.isUuid(mutation.expressionId) || mutation.expression.id !== mutation.expressionId || !checkedExpression.ok) {
      return { ok: false, error: error("invalid-mutation", `${path} expression payload is invalid.`) };
    }
    return { ok: true, value: { ...mutation, expression: checkedExpression.value } };
  }
  if (mutation.operation === "replace-library") {
    const exact = readRecord(input, mutationKeys(mutation.operation), mutationKeys(mutation.operation), path);
    if (!exact.ok) return exact;
    const checkedLibrary = model.validateLibrary(mutation.library);
    const checkedArchive = validateArchive(mutation.archive, model, `${path}.archive`);
    if (!checkedLibrary.ok || !checkedArchive.ok) return { ok: false, error: error("invalid-mutation", `${path} replacement payload is invalid.`) };
    const consistency = validateArchiveAgainstLibrary(checkedArchive.value, checkedLibrary.value);
    if (!consistency.ok) return { ok: false, error: error("invalid-mutation", `${path} replacement archive does not match its library.`) };
    return { ok: true, value: { ...mutation, library: checkedLibrary.value, archive: checkedArchive.value } };
  }
  return { ok: false, error: error("invalid-mutation", `${path} operation is not supported.`) };
}

function validateArchiveAgainstLibrary(archive, library) {
  const archiveById = new Map(archive.map(item => [item.id, item]));
  const tombstones = new Map(library.deletedExpressions.map(item => [item.id, item.deletedAt]));
  for (const item of archive) {
    if (library.expressions.some(expression => expression.id === item.id) || tombstones.get(item.id) !== item.deletedAt) {
      return { ok: false, error: error("archive-library-mismatch", "Deleted expression archive does not match library tombstones.") };
    }
  }
  if (tombstones.size !== archiveById.size) return { ok: false, error: error("archive-library-mismatch", "Every deletion tombstone requires a recoverable expression archive.") };
  return { ok: true };
}

function validateDocument(input, model, scope) {
  const record = readRecord(input, ["schemaVersion", "scope", "revision", "library"], ["schemaVersion", "scope", "revision", "library"], "libraryDocument");
  if (!record.ok) return record;
  const value = record.value;
  if (value.schemaVersion !== STORAGE_SCHEMA_VERSION) return { ok: false, error: error("unsupported-schema", "Stored expression library envelope version is unsupported.") };
  if (value.scope !== scope) return { ok: false, error: error("scope-mismatch", "Stored expression library belongs to a different scope.") };
  if (!Number.isSafeInteger(value.revision) || value.revision < 0) return { ok: false, error: error("invalid-revision", "Stored expression library revision is invalid.") };
  const library = model.validateLibrary(value.library);
  if (!library.ok) return { ok: false, error: error("invalid-library", "Stored expression library failed schema validation.", { validation: library.errors }) };
  return { ok: true, value: { schemaVersion: STORAGE_SCHEMA_VERSION, scope, revision: value.revision, library: library.value } };
}

function validateOutbox(input, model, scope) {
  const record = readRecord(input, ["schemaVersion", "scope", "revision", "pending", "archive", "transaction"], ["schemaVersion", "scope", "revision", "pending", "archive", "transaction"], "outbox");
  if (!record.ok) return record;
  const value = record.value;
  if (value.schemaVersion !== STORAGE_SCHEMA_VERSION) return { ok: false, error: error("unsupported-schema", "Expression outbox version is unsupported.") };
  if (value.scope !== scope) return { ok: false, error: error("scope-mismatch", "Stored expression outbox belongs to a different scope.") };
  if (!Number.isSafeInteger(value.revision) || value.revision < 0 || !Array.isArray(value.pending)) return { ok: false, error: error("invalid-outbox", "Expression outbox metadata is invalid.") };
  if (value.pending.length > MAX_PENDING_MUTATIONS) return { ok: false, error: error("outbox-limit", "Expression outbox contains too many pending mutations.") };
  const pending = [];
  const mutationIds = new Set();
  let lastSequence = 0;
  for (let index = 0; index < value.pending.length; index++) {
    const checked = validateMutation(value.pending[index], model, scope, `outbox.pending[${index}]`);
    if (!checked.ok) return checked;
    if (checked.value.sequence <= lastSequence || mutationIds.has(checked.value.id)) return { ok: false, error: error("invalid-outbox-order", "Outbox mutation IDs and sequence numbers must be unique and increasing.") };
    mutationIds.add(checked.value.id);
    lastSequence = checked.value.sequence;
    pending.push(checked.value);
  }
  const archive = validateArchive(value.archive, model, "outbox.archive");
  if (!archive.ok) return archive;
  let transaction = null;
  if (value.transaction !== null) {
    const checkedTransaction = readRecord(value.transaction,
      ["baseRevision", "targetRevision", "baseFingerprint", "targetFingerprint", "mutation"],
      ["baseRevision", "targetRevision", "baseFingerprint", "targetFingerprint", "mutation"], "outbox.transaction");
    if (!checkedTransaction.ok) return checkedTransaction;
    const tx = checkedTransaction.value;
    const mutation = validateMutation(tx.mutation, model, scope, "outbox.transaction.mutation");
    if (!mutation.ok || !Number.isSafeInteger(tx.baseRevision) || !Number.isSafeInteger(tx.targetRevision) ||
      tx.baseRevision !== value.revision || tx.targetRevision !== tx.baseRevision + 1 ||
      !/^[0-9a-f]{16}$/.test(tx.baseFingerprint) || !/^[0-9a-f]{16}$/.test(tx.targetFingerprint) ||
      mutation.value.sequence !== value.revision + 1 || mutationIds.has(mutation.value.id)) {
      return { ok: false, error: error("invalid-transaction", "Expression outbox recovery transaction is invalid.") };
    }
    transaction = { ...tx, mutation: mutation.value };
  }
  return { ok: true, value: { schemaVersion: STORAGE_SCHEMA_VERSION, scope, revision: value.revision, pending, archive: archive.value, transaction } };
}

function emptyOutbox(scope, revision = 0) {
  return { schemaVersion: STORAGE_SCHEMA_VERSION, scope, revision, pending: [], archive: [], transaction: null };
}

function applyMutation(document, archive, mutation, model) {
  let library = clone(document.library);
  let nextArchive = clone(archive);
  if (mutation.operation === "replace-library") {
    library = clone(mutation.library);
    nextArchive = clone(mutation.archive);
  } else if (mutation.operation === "upsert") {
    const expression = model.validateExpression(mutation.expression).value;
    const existing = library.expressions.findIndex(item => item.id === expression.id);
    if (existing === -1) library.expressions.push(expression);
    else library.expressions[existing] = expression;
    library.deletedExpressions = library.deletedExpressions.filter(item => item.id !== expression.id);
    nextArchive = nextArchive.filter(item => item.id !== expression.id);
  } else if (mutation.operation === "delete") {
    const existing = library.expressions.findIndex(item => item.id === mutation.expressionId);
    if (existing !== -1) library.expressions.splice(existing, 1);
    library.deletedExpressions = library.deletedExpressions.filter(item => item.id !== mutation.expressionId);
    library.deletedExpressions.push({ id: mutation.expressionId, deletedAt: mutation.createdAt });
    nextArchive = nextArchive.filter(item => item.id !== mutation.expressionId);
    nextArchive.push({ id: mutation.expressionId, deletedAt: mutation.createdAt, expression: clone(mutation.expression) });
  } else if (mutation.operation === "restore") {
    const expression = model.validateExpression(mutation.expression).value;
    if (!library.expressions.some(item => item.id === expression.id)) library.expressions.push(expression);
    library.deletedExpressions = library.deletedExpressions.filter(item => item.id !== expression.id);
    nextArchive = nextArchive.filter(item => item.id !== expression.id);
  }
  library.updatedAt = mutation.createdAt;
  const checkedLibrary = model.validateLibrary(library);
  const checkedArchive = validateArchive(nextArchive, model);
  if (!checkedLibrary.ok || !checkedArchive.ok || !validateArchiveAgainstLibrary(checkedArchive.value, checkedLibrary.value).ok) {
    return { ok: false, error: error("mutation-invalid", "Expression mutation would produce an invalid library or archive.") };
  }
  return {
    ok: true,
    document: { schemaVersion: STORAGE_SCHEMA_VERSION, scope: document.scope, revision: document.revision + 1, library: checkedLibrary.value },
    archive: checkedArchive.value
  };
}

function makeResultState(document, outbox) {
  return success({
    library: clone(document.library),
    revision: document.revision,
    scope: document.scope,
    outbox: clone(outbox)
  });
}

function createExpressionStorage(options = {}) {
  const scope = normalizeScope(options.scope === undefined ? "guest" : options.scope);
  const storage = Object.hasOwn(options, "storage") ? options.storage : getDefaultStorage();
  const prefix = scope?.token ?? null;
  const keys = prefix ? {
    library: `mila-expression-library-v1:${prefix}`,
    outbox: `mila-expression-outbox-v1:${prefix}`
  } : null;
  let queue = Promise.resolve();
  let modelPromise;

  function withModel() {
    if (!modelPromise) modelPromise = import("./expression-model.mjs");
    return modelPromise;
  }

  function enqueue(callback) {
    const task = queue.then(callback, callback);
    queue = task.then(() => undefined, () => undefined);
    return task;
  }

  function availabilityError() {
    if (!scope) return error("invalid-scope", "Scope must be 'guest' or an account:<user-id> value.");
    if (!storage || typeof storage.getItem !== "function" || typeof storage.setItem !== "function") return error("storage-unavailable", "Browser localStorage is unavailable.");
    return null;
  }

  function readRaw(key) {
    try {
      const value = storage.getItem(key);
      if (value !== null && typeof value !== "string") return { ok: false, error: error("invalid-storage-value", "localStorage returned a non-string value.") };
      return { ok: true, value };
    } catch (cause) {
      return { ok: false, error: storageFailure(cause, "reading") };
    }
  }

  function writeRaw(key, raw, action) {
    try {
      storage.setItem(key, raw);
      return { ok: true };
    } catch (cause) {
      return { ok: false, error: storageFailure(cause, action) };
    }
  }

  function parseRaw(raw, label, validator) {
    let parsed;
    try { parsed = JSON.parse(raw); }
    catch { return { ok: false, error: error(`corrupt-${label}`, `Stored expression ${label} is not valid JSON.`) }; }
    try {
      const result = validator(parsed);
      if (!result.ok) return { ok: false, error: error(`corrupt-${label}`, `Stored expression ${label} failed validation.`, { cause: result.error }) };
      return result;
    } catch {
      return { ok: false, error: error(`corrupt-${label}`, `Stored expression ${label} could not be validated safely.`) };
    }
  }

  function parseDocument(raw, model) {
    return parseRaw(raw, "library", value => validateDocument(value, model, scope.token));
  }

  function parseOutbox(raw, model) {
    return parseRaw(raw, "outbox", value => validateOutbox(value, model, scope.token));
  }

  function validateStateConsistency(document, outbox) {
    if (outbox.transaction) {
      if (document.revision !== outbox.transaction.baseRevision && document.revision !== outbox.transaction.targetRevision) {
        return { ok: false, error: error("revision-conflict", "Stored library revision conflicts with the pending recovery transaction.") };
      }
      if (document.revision === outbox.transaction.baseRevision && fingerprint(document) !== outbox.transaction.baseFingerprint) {
        return { ok: false, error: error("revision-conflict", "Stored library changed before the pending transaction could be recovered.") };
      }
      if (document.revision === outbox.transaction.targetRevision && fingerprint(document) !== outbox.transaction.targetFingerprint) {
        return { ok: false, error: error("revision-conflict", "Stored library does not match the pending transaction result.") };
      }
      return { ok: true };
    }
    if (document.revision !== outbox.revision) return { ok: false, error: error("revision-conflict", "Library and outbox revisions do not match.") };
    return validateArchiveAgainstLibrary(outbox.archive, document.library);
  }

  function finalizeTransaction(document, outbox, transaction, archive) {
    const archiveConsistency = validateArchiveAgainstLibrary(archive, document.library);
    if (!archiveConsistency.ok) return archiveConsistency;
    const nextOutbox = {
      schemaVersion: STORAGE_SCHEMA_VERSION,
      scope: scope.token,
      revision: transaction.targetRevision,
      pending: [...outbox.pending, transaction.mutation],
      archive,
      transaction: null
    };
    const checked = validateOutbox(nextOutbox, modelCache, scope.token);
    if (!checked.ok) return checked;
    if (jsonSize(checked.value) > MAX_OUTBOX_BYTES) return { ok: false, error: error("outbox-limit", "Expression outbox exceeds its configured storage limit.") };
    const nextRaw = JSON.stringify(checked.value);
    const currentLibrary = readRaw(keys.library);
    const currentOutbox = readRaw(keys.outbox);
    if (!currentLibrary.ok || !currentOutbox.ok) return { ok: false, error: currentLibrary.error ?? currentOutbox.error };
    const expectedLibraryRaw = JSON.stringify(document);
    if (currentLibrary.value !== expectedLibraryRaw || !outbox._stagedRaw || currentOutbox.value !== outbox._stagedRaw) {
      return { ok: false, error: error("revision-conflict", "Storage changed while the expression transaction was being finalized.") };
    }
    const written = writeRaw(keys.outbox, nextRaw, "finalizing the expression outbox");
    if (!written.ok) return { ok: false, error: written.error, recoveryPending: true };
    return { ok: true, outbox: checked.value };
  }

  let modelCache;

  function recoverTransaction(document, outbox, rawLibrary, rawOutbox) {
    const tx = outbox.transaction;
    const consistency = validateStateConsistency(document, outbox);
    if (!consistency.ok) return consistency;
    let target = document;
    let targetArchive;
    if (document.revision === tx.baseRevision) {
      const applied = applyMutation(document, outbox.archive, tx.mutation, modelCache);
      if (!applied.ok || applied.document.revision !== tx.targetRevision || fingerprint(applied.document) !== tx.targetFingerprint) {
        return { ok: false, error: error("revision-conflict", "Pending transaction does not produce its declared recovery result.") };
      }
      target = applied.document;
      targetArchive = applied.archive;
      const currentLibrary = readRaw(keys.library);
      const currentOutbox = readRaw(keys.outbox);
      if (!currentLibrary.ok || !currentOutbox.ok) return { ok: false, error: currentLibrary.error ?? currentOutbox.error };
      if (currentLibrary.value !== rawLibrary || currentOutbox.value !== rawOutbox) {
        return { ok: false, error: error("revision-conflict", "Storage changed while recovery was being prepared.") };
      }
      const writtenLibrary = writeRaw(keys.library, JSON.stringify(target), "recovering the expression library");
      if (!writtenLibrary.ok) return { ok: false, error: writtenLibrary.error, recoveryPending: true };
    } else {
      const archiveResult = tx.mutation.operation === "replace-library"
        ? validateArchive(tx.mutation.archive, modelCache)
        : (() => {
            const next = clone(outbox.archive);
            if (tx.mutation.operation === "delete") {
              const filtered = next.filter(item => item.id !== tx.mutation.expressionId);
              filtered.push({ id: tx.mutation.expressionId, deletedAt: tx.mutation.createdAt, expression: clone(tx.mutation.expression) });
              return validateArchive(filtered, modelCache);
            }
            if (tx.mutation.operation === "restore" || tx.mutation.operation === "upsert") return validateArchive(next.filter(item => item.id !== tx.mutation.expressionId), modelCache);
            return validateArchive(next, modelCache);
          })();
      if (!archiveResult.ok) return archiveResult;
      targetArchive = archiveResult.value;
    }
    const archiveConsistency = validateArchiveAgainstLibrary(targetArchive, target.library);
    if (!archiveConsistency.ok) return archiveConsistency;
    const staged = { ...outbox, _stagedRaw: rawOutbox };
    const finalized = finalizeTransaction(target, staged, tx, targetArchive);
    if (!finalized.ok) return finalized;
    return { ok: true, document: target, outbox: finalized.outbox };
  }

  function createInitialState(model) {
    const timestamp = getNow(model);
    if (!timestamp.ok) return timestamp;
    const library = model.createLibrary({ updatedAt: timestamp.value });
    const document = { schemaVersion: STORAGE_SCHEMA_VERSION, scope: scope.token, revision: 0, library };
    const outbox = emptyOutbox(scope.token);
    const documentWrite = writeRaw(keys.library, JSON.stringify(document), "initializing the expression library");
    if (!documentWrite.ok) return { ok: false, error: documentWrite.error };
    const outboxWrite = writeRaw(keys.outbox, JSON.stringify(outbox), "initializing the expression outbox");
    if (!outboxWrite.ok) return { ok: false, error: outboxWrite.error, recoveryPending: true };
    return { ok: true, document, outbox };
  }

  function getNow(model) {
    let value;
    try { value = typeof options.now === "function" ? options.now() : options.now ?? new Date().toISOString(); }
    catch { return { ok: false, error: error("invalid-clock", "The local expression clock failed.") }; }
    if (!model.isValidTimestamp(value)) return { ok: false, error: error("invalid-clock", "The local expression clock must return a canonical UTC timestamp.") };
    return { ok: true, value };
  }

  function newId(model) {
    let id;
    try { id = typeof options.createId === "function" ? options.createId() : model.createId(); }
    catch { return { ok: false, error: error("id-generation-failed", "A secure expression mutation ID could not be generated.") }; }
    return model.isUuid(id) ? { ok: true, value: id } : { ok: false, error: error("invalid-id", "Mutation ID generator returned an invalid UUID v4.") };
  }

  function loadState() {
    const unavailable = availabilityError();
    if (unavailable) return { ok: false, error: unavailable };
    const libraryRaw = readRaw(keys.library);
    const outboxRaw = readRaw(keys.outbox);
    if (!libraryRaw.ok || !outboxRaw.ok) return { ok: false, error: libraryRaw.error ?? outboxRaw.error };
    if (libraryRaw.value === null && outboxRaw.value === null) {
      const initialized = createInitialState(modelCache);
      if (!initialized.ok) return initialized;
      return { ok: true, document: initialized.document, outbox: initialized.outbox };
    }
    if (libraryRaw.value === null || outboxRaw.value === null) {
      if (libraryRaw.value !== null && outboxRaw.value === null) {
        const documentResult = parseDocument(libraryRaw.value, modelCache);
        if (!documentResult.ok) return documentResult;
        const emptyLibrary = documentResult.value.revision === 0 && documentResult.value.library.expressions.length === 0 && documentResult.value.library.deletedExpressions.length === 0;
        if (!emptyLibrary) return { ok: false, error: error("missing-outbox", "Expression outbox is missing; library data was preserved and no write was performed.") };
        const initializedOutbox = emptyOutbox(scope.token, 0);
        const written = writeRaw(keys.outbox, JSON.stringify(initializedOutbox), "repairing empty expression initialization");
        if (!written.ok) return { ok: false, error: written.error };
        return { ok: true, document: documentResult.value, outbox: initializedOutbox };
      }
      if (libraryRaw.value === null && outboxRaw.value !== null) {
        const outboxResult = parseOutbox(outboxRaw.value, modelCache);
        if (!outboxResult.ok) return outboxResult;
        if (outboxResult.value.revision !== 0 || outboxResult.value.pending.length || outboxResult.value.transaction || outboxResult.value.archive.length) {
          return { ok: false, error: error("missing-library", "Expression library is missing while recoverable data exists in the outbox.") };
        }
        const timestamp = getNow(modelCache);
        if (!timestamp.ok) return timestamp;
        const document = { schemaVersion: STORAGE_SCHEMA_VERSION, scope: scope.token, revision: 0, library: modelCache.createLibrary({ updatedAt: timestamp.value }) };
        const written = writeRaw(keys.library, JSON.stringify(document), "repairing empty expression initialization");
        if (!written.ok) return { ok: false, error: written.error };
        return { ok: true, document, outbox: outboxResult.value };
      }
    }
    const documentResult = parseDocument(libraryRaw.value, modelCache);
    if (!documentResult.ok) return documentResult;
    const outboxResult = parseOutbox(outboxRaw.value, modelCache);
    if (!outboxResult.ok) return outboxResult;
    const state = { document: documentResult.value, outbox: outboxResult.value };
    if (state.outbox.transaction) {
      const recovered = recoverTransaction(state.document, state.outbox, libraryRaw.value, outboxRaw.value);
      if (!recovered.ok) return recovered;
      return { ok: true, document: recovered.document, outbox: recovered.outbox };
    }
    const consistency = validateStateConsistency(state.document, state.outbox);
    if (!consistency.ok) return consistency;
    return { ok: true, document: state.document, outbox: state.outbox };
  }

  function validateExpression(expression) {
    const checked = modelCache.validateExpression(expression);
    if (!checked.ok) return { ok: false, error: error("invalid-expression", "Expression failed domain validation.", { validation: checked.errors }) };
    return { ok: true, expression: checked.value };
  }

  function makeMutation(state, operation, data, targetArchive) {
    if (state.outbox.pending.length >= MAX_PENDING_MUTATIONS) return { ok: false, error: error("outbox-limit", "Expression outbox has reached its pending mutation limit.") };
    const id = newId(modelCache);
    if (!id.ok) return id;
    const timestamp = Object.hasOwn(data, "createdAt")
      ? (modelCache.isValidTimestamp(data.createdAt) ? { ok: true, value: data.createdAt } : { ok: false, error: error("invalid-timestamp", "Mutation timestamp is invalid.") })
      : getNow(modelCache);
    if (!timestamp.ok) return timestamp;
    const mutation = {
      id: id.value,
      sequence: state.outbox.revision + 1,
      operation,
      createdAt: timestamp.value,
      ...data
    };
    const checked = validateMutation(mutation, modelCache, scope.token);
    if (!checked.ok) return checked;
    const archiveCheck = validateArchive(targetArchive, modelCache);
    if (!archiveCheck.ok) return archiveCheck;
    return { ok: true, mutation: checked.value, targetArchive: archiveCheck.value, timestamp: timestamp.value };
  }

  function commitMutation(state, mutation, targetArchive) {
    const expectedRevision = state.document.revision;
    const applied = applyMutation(state.document, state.outbox.archive, mutation, modelCache);
    if (!applied.ok) return applied;
    if (applied.document.revision !== expectedRevision + 1 || !isSame(applied.archive, targetArchive)) {
      return { ok: false, error: error("mutation-invalid", "Expression mutation produced an unexpected archive or revision.") };
    }
    const transaction = {
      baseRevision: expectedRevision,
      targetRevision: expectedRevision + 1,
      baseFingerprint: fingerprint(state.document),
      targetFingerprint: fingerprint(applied.document),
      mutation
    };
    const stagedOutbox = { ...state.outbox, transaction };
    const checkedOutbox = validateOutbox(stagedOutbox, modelCache, scope.token);
    if (!checkedOutbox.ok) return checkedOutbox;
    if (jsonSize(checkedOutbox.value) > MAX_OUTBOX_BYTES) return { ok: false, error: error("outbox-limit", "Expression outbox exceeds its configured storage limit.") };
    const stagedRaw = JSON.stringify(checkedOutbox.value);
    const currentLibrary = readRaw(keys.library);
    const currentOutbox = readRaw(keys.outbox);
    const expectedLibraryRaw = JSON.stringify(state.document);
    const expectedOutboxRaw = JSON.stringify(state.outbox);
    if (!currentLibrary.ok || !currentOutbox.ok) return { ok: false, error: currentLibrary.error ?? currentOutbox.error };
    if (currentLibrary.value !== expectedLibraryRaw || currentOutbox.value !== expectedOutboxRaw) {
      return { ok: false, error: error("revision-conflict", "Local expression data changed before the mutation could be committed.") };
    }
    const stageWrite = writeRaw(keys.outbox, stagedRaw, "staging an expression mutation");
    if (!stageWrite.ok) return { ok: false, error: stageWrite.error };
    const afterStageLibrary = readRaw(keys.library);
    const afterStageOutbox = readRaw(keys.outbox);
    if (!afterStageLibrary.ok || !afterStageOutbox.ok) return { ok: false, error: afterStageLibrary.error ?? afterStageOutbox.error, recoveryPending: true };
    if (afterStageLibrary.value !== expectedLibraryRaw || afterStageOutbox.value !== stagedRaw) {
      return { ok: false, error: error("revision-conflict", "Storage changed while the expression mutation was staged."), recoveryPending: true };
    }
    const targetRaw = JSON.stringify(applied.document);
    const libraryWrite = writeRaw(keys.library, targetRaw, "committing the expression library");
    if (!libraryWrite.ok) return { ok: false, error: libraryWrite.error, recoveryPending: true };
    const committedLibrary = readRaw(keys.library);
    const committedOutbox = readRaw(keys.outbox);
    if (!committedLibrary.ok || !committedOutbox.ok) return { ok: false, error: committedLibrary.error ?? committedOutbox.error, recoveryPending: true };
    if (committedLibrary.value !== targetRaw || committedOutbox.value !== stagedRaw) {
      return { ok: false, error: error("revision-conflict", "Storage changed before the expression mutation could be finalized."), recoveryPending: true };
    }
    const stagedState = { ...checkedOutbox.value, _stagedRaw: stagedRaw };
    const finalized = finalizeTransaction(applied.document, stagedState, transaction, applied.archive);
    if (!finalized.ok) return { ok: false, error: finalized.error, recoveryPending: finalized.recoveryPending ?? true };
    try { if (typeof options.onMutation === "function") queueMicrotask(() => options.onMutation({ mutationId: mutation.id, operation: mutation.operation })); } catch {}
    return { ok: true, document: applied.document, outbox: finalized.outbox, mutation };
  }

  async function run(callback) {
    let model;
    try { model = await withModel(); }
    catch { return failure("domain-unavailable", "Expression domain modules could not be loaded."); }
    return enqueue(() => {
      modelCache = model;
      const loaded = loadState();
      if (!loaded.ok) return loaded;
      return callback(loaded, model);
    }).catch(() => failure("storage-error", "Expression storage operation failed safely."));
  }

  const api = {
    keys,
    scope: prefix,

    initialize() {
      return run(loaded => makeResultState(loaded.document, loaded.outbox));
    },

    getState() {
      return run(loaded => makeResultState(loaded.document, loaded.outbox));
    },

    getPendingMutations() {
      return run(loaded => success({ mutations: clone(loaded.outbox.pending), revision: loaded.document.revision }));
    },

    applyRemoteState(input, applyOptions = {}) {
      return run((loaded, model) => {
        const record = readRecord(input, ["library", "archive"], ["library", "archive"], "remoteState");
        if (!record.ok) return record;
        const library = model.validateLibrary(record.value.library);
        const archive = validateArchive(record.value.archive, model);
        if (!library.ok || !archive.ok) return failure("invalid-remote-state", "Cloud expression data failed local domain validation.");
        const consistency = validateArchiveAgainstLibrary(archive.value, library.value);
        if (!consistency.ok) return failure("invalid-remote-state", "Cloud deletion archive does not match the expression library.");
        if (loaded.outbox.pending.length || loaded.outbox.transaction) return failure("pending-local-mutations", "Cloud data cannot replace a library with pending local changes.");
        if (applyOptions.expectedRevision !== loaded.document.revision) return failure("revision-conflict", "Local expression library changed before cloud data could be applied.", { currentRevision: loaded.document.revision });
        const nextRevision = loaded.document.revision + 1;
        if (!Number.isSafeInteger(nextRevision)) return failure("revision-limit", "Local expression revision limit was reached.");
        const document = { schemaVersion: STORAGE_SCHEMA_VERSION, scope: scope.token, revision: nextRevision, library: library.value };
        const outbox = { schemaVersion: STORAGE_SCHEMA_VERSION, scope: scope.token, revision: nextRevision, pending: [], archive: archive.value, transaction: null };
        const checkedDocument = validateDocument(document, model, scope.token);
        const checkedOutbox = validateOutbox(outbox, model, scope.token);
        if (!checkedDocument.ok || !checkedOutbox.ok) return failure("invalid-remote-state", "Cloud data failed storage-envelope validation.");
        const oldLibrary = readRaw(keys.library);
        const oldOutbox = readRaw(keys.outbox);
        if (!oldLibrary.ok) return oldLibrary;
        if (!oldOutbox.ok) return oldOutbox;
        if (oldLibrary.value !== JSON.stringify(loaded.document) || oldOutbox.value !== JSON.stringify(loaded.outbox)) {
          return failure("revision-conflict", "Local expression data changed in another tab before cloud data could be applied.");
        }
        const nextLibraryRaw = JSON.stringify(checkedDocument.value);
        const nextOutboxRaw = JSON.stringify(checkedOutbox.value);
        const libraryWrite = writeRaw(keys.library, nextLibraryRaw, "applying cloud expression data");
        if (!libraryWrite.ok) return libraryWrite;
        const outboxWrite = writeRaw(keys.outbox, nextOutboxRaw, "applying cloud expression outbox state");
        if (!outboxWrite.ok) {
          try { if (oldLibrary.value === null) storage.removeItem(keys.library); else storage.setItem(keys.library, oldLibrary.value); } catch {}
          return outboxWrite;
        }
        const verifiedLibrary = readRaw(keys.library);
        const verifiedOutbox = readRaw(keys.outbox);
        if (!verifiedLibrary.ok || !verifiedOutbox.ok || verifiedLibrary.value !== nextLibraryRaw || verifiedOutbox.value !== nextOutboxRaw) {
          try {
            if (oldLibrary.value === null) storage.removeItem(keys.library); else storage.setItem(keys.library, oldLibrary.value);
            if (oldOutbox.value === null) storage.removeItem(keys.outbox); else storage.setItem(keys.outbox, oldOutbox.value);
          } catch {}
          return failure("remote-apply-incomplete", "Cloud data could not be committed atomically; the previous local state was restored where possible.", { recoveryPending: true });
        }
        return success({ revision: nextRevision, library: clone(checkedDocument.value.library) });
      });
    },

    acknowledgeMutation(mutationId) {
      return run((loaded, model) => {
        if (!model.isUuid(mutationId)) return failure("invalid-id", "Mutation ID must be a UUID v4.");
        const first = loaded.outbox.pending[0];
        if (!first || first.id !== mutationId) {
          return failure("outbox-order-conflict", "Only the first pending expression mutation can be acknowledged.");
        }
        const nextOutbox = {
          schemaVersion: STORAGE_SCHEMA_VERSION,
          scope: scope.token,
          revision: loaded.outbox.revision,
          pending: loaded.outbox.pending.slice(1),
          archive: loaded.outbox.archive,
          transaction: null
        };
        const checked = validateOutbox(nextOutbox, model, scope.token);
        if (!checked.ok) return checked;
        const written = writeRaw(keys.outbox, JSON.stringify(checked.value), "acknowledging a cloud-saved expression mutation");
        if (!written.ok) return written;
        return success({ acknowledgedMutationId: mutationId, remaining: checked.value.pending.length });
      });
    },

    listExpressions() {
      return run(loaded => success({ expressions: clone(loaded.document.library.expressions), revision: loaded.document.revision }));
    },

    getExpression(expressionId) {
      return run((loaded, model) => {
        if (!model.isUuid(expressionId)) return failure("invalid-id", "Expression ID must be a UUID v4.");
        return success({ expression: clone(loaded.document.library.expressions.find(item => item.id === expressionId) ?? null), revision: loaded.document.revision });
      });
    },

    createExpression(input, mutationOptions = {}) {
      return run((loaded, model) => {
        const expression = validateExpression(input);
        if (!expression.ok) return expression;
        if (loaded.document.library.expressions.some(item => item.id === expression.expression.id)) return failure("expression-exists", "An expression with this ID already exists.");
        if (loaded.document.library.deletedExpressions.some(item => item.id === expression.expression.id)) return failure("expression-deleted", "A deleted expression with this ID must be restored explicitly.");
        if (loaded.document.revision !== mutationOptions.expectedRevision && mutationOptions.expectedRevision !== undefined) return failure("revision-conflict", "Library changed since it was read.", { currentRevision: loaded.document.revision });
        const made = makeMutation(loaded, "upsert", { expressionId: expression.expression.id, expression: expression.expression }, loaded.outbox.archive);
        if (!made.ok) return made;
        const committed = commitMutation(loaded, made.mutation, made.targetArchive);
        return committed.ok ? success({ expression: clone(expression.expression), revision: committed.document.revision, mutationId: committed.mutation.id }) : committed;
      });
    },

    updateExpression(input, mutationOptions = {}) {
      return run((loaded, model) => {
        const expression = validateExpression(input);
        if (!expression.ok) return expression;
        if (!loaded.document.library.expressions.some(item => item.id === expression.expression.id)) return failure("not-found", "Expression does not exist.");
        if (mutationOptions.expectedRevision === undefined) return failure("expected-revision-required", "Expression update requires the revision read by the caller.");
        if (!Number.isSafeInteger(mutationOptions.expectedRevision) || mutationOptions.expectedRevision < 0) return failure("invalid-revision", "expectedRevision must be a nonnegative safe integer.");
        if (loaded.document.revision !== mutationOptions.expectedRevision && mutationOptions.expectedRevision !== undefined) return failure("revision-conflict", "Library changed since it was read.", { currentRevision: loaded.document.revision });
        const made = makeMutation(loaded, "upsert", { expressionId: expression.expression.id, expression: expression.expression }, loaded.outbox.archive);
        if (!made.ok) return made;
        const committed = commitMutation(loaded, made.mutation, made.targetArchive);
        return committed.ok ? success({ expression: clone(expression.expression), revision: committed.document.revision, mutationId: committed.mutation.id }) : committed;
      });
    },

    deleteExpression(expressionId, mutationOptions = {}) {
      return run((loaded, model) => {
        if (!model.isUuid(expressionId)) return failure("invalid-id", "Expression ID must be a UUID v4.");
        if (mutationOptions.expectedRevision === undefined) return failure("expected-revision-required", "Expression deletion requires the revision read by the caller.");
        if (!Number.isSafeInteger(mutationOptions.expectedRevision) || mutationOptions.expectedRevision < 0) return failure("invalid-revision", "expectedRevision must be a nonnegative safe integer.");
        const expression = loaded.document.library.expressions.find(item => item.id === expressionId);
        if (!expression) return failure("not-found", "Expression does not exist.");
        if (loaded.document.revision !== mutationOptions.expectedRevision && mutationOptions.expectedRevision !== undefined) return failure("revision-conflict", "Library changed since it was read.", { currentRevision: loaded.document.revision });
        const timestamp = getNow(model);
        if (!timestamp.ok) return timestamp;
        const targetArchive = loaded.outbox.archive.filter(item => item.id !== expressionId);
        targetArchive.push({ id: expressionId, deletedAt: timestamp.value, expression: clone(expression) });
        const made = makeMutation(loaded, "delete", { expressionId, expression: clone(expression), createdAt: timestamp.value }, targetArchive);
        if (!made.ok) return made;
        const committed = commitMutation(loaded, made.mutation, made.targetArchive);
        return committed.ok ? success({ expressionId, revision: committed.document.revision, mutationId: committed.mutation.id }) : committed;
      });
    },

    restoreExpression(expressionId, mutationOptions = {}) {
      return run((loaded, model) => {
        if (!model.isUuid(expressionId)) return failure("invalid-id", "Expression ID must be a UUID v4.");
        if (mutationOptions.expectedRevision === undefined) return failure("expected-revision-required", "Expression restore requires the revision read by the caller.");
        if (!Number.isSafeInteger(mutationOptions.expectedRevision) || mutationOptions.expectedRevision < 0) return failure("invalid-revision", "expectedRevision must be a nonnegative safe integer.");
        if (loaded.document.library.expressions.some(item => item.id === expressionId)) return failure("expression-exists", "Expression is already active.");
        const archived = loaded.outbox.archive.find(item => item.id === expressionId);
        if (!archived) return failure("not-found", "No locally recoverable deleted expression was found.");
        if (loaded.document.revision !== mutationOptions.expectedRevision && mutationOptions.expectedRevision !== undefined) return failure("revision-conflict", "Library changed since it was read.", { currentRevision: loaded.document.revision });
        const targetArchive = loaded.outbox.archive.filter(item => item.id !== expressionId);
        const made = makeMutation(loaded, "restore", { expressionId, expression: clone(archived.expression) }, targetArchive);
        if (!made.ok) return made;
        const committed = commitMutation(loaded, made.mutation, made.targetArchive);
        return committed.ok ? success({ expression: clone(archived.expression), revision: committed.document.revision, mutationId: committed.mutation.id }) : committed;
      });
    },

    listDeleted() {
      return run(loaded => success({ expressions: clone(loaded.outbox.archive), revision: loaded.document.revision }));
    },

    createBackup() {
      return run(loaded => {
        const timestamp = getNow(modelCache);
        if (!timestamp.ok) return timestamp;
        const backup = {
          schemaVersion: BACKUP_SCHEMA_VERSION,
          scope: scope.token,
          createdAt: timestamp.value,
          library: clone(loaded.document.library),
          deletedExpressions: clone(loaded.outbox.archive)
        };
        if (jsonSize(backup) > MAX_OUTBOX_BYTES) return failure("backup-too-large", "Expression backup exceeds its configured size limit.");
        return success({ backup, revision: loaded.document.revision });
      });
    },

    restoreBackup(input, restoreOptions = {}) {
      return run((loaded, model) => {
        let parsed = input;
        if (typeof input === "string") {
          try { parsed = JSON.parse(input); }
          catch { return failure("invalid-backup", "Backup is not valid JSON."); }
        }
        const record = readRecord(parsed, ["schemaVersion", "scope", "createdAt", "library", "deletedExpressions"], ["schemaVersion", "scope", "createdAt", "library", "deletedExpressions"], "backup");
        if (!record.ok) return failure("invalid-backup", "Backup fields are invalid.", { cause: record.error });
        const backup = record.value;
        if (backup.schemaVersion !== BACKUP_SCHEMA_VERSION || !validTimestamp(model, backup.createdAt)) return failure("invalid-backup", "Backup schema or timestamp is invalid.");
        if (backup.scope !== scope.token) return failure("scope-mismatch", "Backup belongs to a different local account scope.");
        const library = model.validateLibrary(backup.library);
        const archive = validateArchive(backup.deletedExpressions, model, "backup.deletedExpressions");
        if (!library.ok || !archive.ok || !validateArchiveAgainstLibrary(archive.value, library.value).ok) return failure("invalid-backup", "Backup library or deletion archive failed validation.");
        const isIdentical = isSame(loaded.document.library, library.value) && isSame(loaded.outbox.archive, archive.value);
        if (isIdentical) return success({ unchanged: true, revision: loaded.document.revision, library: clone(loaded.document.library) });
        const localDataExists = loaded.document.revision !== 0 || loaded.document.library.expressions.length !== 0 || loaded.document.library.deletedExpressions.length !== 0 || loaded.outbox.pending.length !== 0 || loaded.outbox.archive.length !== 0;
        if (restoreOptions.expectedRevision === undefined && localDataExists) return failure("revision-conflict", "Restoring over existing local data requires its current revision.", { currentRevision: loaded.document.revision });
        if (restoreOptions.expectedRevision !== undefined && restoreOptions.expectedRevision !== loaded.document.revision) return failure("revision-conflict", "Library changed since the backup restore was prepared.", { currentRevision: loaded.document.revision });
        const timestamp = getNow(model);
        if (!timestamp.ok) return timestamp;
        const backupLibrary = { ...library.value, updatedAt: timestamp.value };
        const made = makeMutation(loaded, "replace-library", { library: backupLibrary, archive: archive.value, createdAt: timestamp.value }, archive.value);
        if (!made.ok) return made;
        const committed = commitMutation(loaded, made.mutation, made.targetArchive);
        return committed.ok ? success({ library: clone(committed.document.library), revision: committed.document.revision, mutationId: committed.mutation.id }) : committed;
      });
    }
  };

  return api;
}

const api = { createExpressionStorage, STORAGE_SCHEMA_VERSION, BACKUP_SCHEMA_VERSION };
if (typeof module !== "undefined" && module.exports) module.exports = api;
if (typeof globalThis !== "undefined") globalThis.MilaExpressionStorage = api;
