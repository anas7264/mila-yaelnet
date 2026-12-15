import { createReviewState, normalizeReview } from "./expression-memory.mjs?v=1";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ISO_UTC_MILLIS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export const EXPRESSION_SCHEMA_VERSION = 1;
export const PARAGRAPH_SCHEMA_VERSION = 1;
export const LIBRARY_SCHEMA_VERSION = 1;
export const DEFAULT_LIMITS = Object.freeze({
  maxTitleCodeUnits: 120,
  maxParagraphs: 128,
  maxParagraphCodeUnits: 16000,
  maxExpressionTextBytes: 131072,
  maxExpressions: 200,
  maxLibraryBytes: 2097152
});

const PARAGRAPH_KEYS = ["schemaVersion", "id", "sourceText", "contentRevision", "createdAt", "updatedAt"];
const EXPRESSION_KEYS = ["schemaVersion", "id", "title", "createdAt", "updatedAt", "paragraphsById", "paragraphOrder", "progressByParagraphId", "memory"];
const EXPRESSION_REQUIRED_KEYS = ["schemaVersion", "id", "title", "createdAt", "updatedAt", "paragraphsById", "paragraphOrder", "progressByParagraphId"];
const PROGRESS_KEYS = ["paragraphId", "contentRevision", "status", "completedAt"];
const LIBRARY_KEYS = ["schemaVersion", "updatedAt", "expressions", "deletedExpressions"];

function isPlainRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function recordValues(value, allowedKeys, requiredKeys, path, errors) {
  if (!isPlainRecord(value)) {
    errors.push(issue("invalid-object", path, "Expected a plain object."));
    return null;
  }
  const out = Object.create(null);
  let invalid = false;
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string" || key === "__proto__" || key === "prototype" || key === "constructor") {
      errors.push(issue("unsafe-key", path, "Object contains a forbidden key."));
      invalid = true;
      continue;
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !Object.hasOwn(descriptor, "value") || descriptor.enumerable !== true) {
      errors.push(issue("invalid-property", `${path}.${key}`, "Properties must be enumerable data properties."));
      invalid = true;
      continue;
    }
    if (allowedKeys && !allowedKeys.includes(key)) {
      errors.push(issue("unknown-field", `${path}.${key}`, "Unknown field."));
      invalid = true;
      continue;
    }
    out[key] = descriptor.value;
  }
  for (const key of requiredKeys) {
    if (!Object.hasOwn(out, key)) {
      errors.push(issue("missing-field", `${path}.${key}`, "Required field is missing."));
      invalid = true;
    }
  }
  return invalid ? null : out;
}

function issue(code, path, message) {
  return { code, path, message };
}

function result(ok, value, errors = [], warnings = []) {
  return { ok, value: ok ? value : null, errors, warnings };
}

function failConstructor(label, validation) {
  if (validation.ok) return validation.value;
  const error = new TypeError(`${label} is invalid: ${validation.errors.map(item => item.code).join(", ")}`);
  error.validation = validation;
  throw error;
}

function safeNow() {
  return new Date().toISOString();
}

function utf8Length(value) {
  return new TextEncoder().encode(value).byteLength;
}

function getLimits(input, errors, path = "limits") {
  const out = { ...DEFAULT_LIMITS };
  if (input === undefined) return out;
  const values = recordValues(input, Object.keys(DEFAULT_LIMITS), [], path, errors);
  if (!values) return out;
  for (const [key, value] of Object.entries(values)) {
    if (!Number.isSafeInteger(value) || value < 1) {
      errors.push(issue("invalid-limit", `${path}.${key}`, "Limit must be a positive safe integer."));
    } else {
      out[key] = value;
    }
  }
  return out;
}

export function createId() {
  if (!globalThis.crypto || typeof globalThis.crypto.randomUUID !== "function") {
    throw new Error("Secure UUID generation is unavailable in this runtime.");
  }
  return globalThis.crypto.randomUUID().toLowerCase();
}

export function isUuid(value) {
  return typeof value === "string" && UUID_V4.test(value);
}

export function isValidTimestamp(value) {
  if (typeof value !== "string" || !ISO_UTC_MILLIS.test(value)) return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function isMeaningfulParagraph(text) {
  return typeof text === "string" && /[^\s\p{P}]/u.test(text);
}

function validateParagraphRecord(input, path, limits, errors) {
  const p = recordValues(input, PARAGRAPH_KEYS, PARAGRAPH_KEYS, path, errors);
  if (!p) return null;
  if (p.schemaVersion !== PARAGRAPH_SCHEMA_VERSION) errors.push(issue("unknown-schema-version", `${path}.schemaVersion`, "Unsupported paragraph schema version."));
  if (!isUuid(p.id)) errors.push(issue("invalid-id", `${path}.id`, "Expected a UUID v4 paragraph ID."));
  if (typeof p.sourceText !== "string" || !isMeaningfulParagraph(p.sourceText)) {
    errors.push(issue("invalid-source-text", `${path}.sourceText`, "Paragraph must contain text beyond whitespace and punctuation."));
  } else if (p.sourceText.length > limits.maxParagraphCodeUnits) {
    errors.push(issue("paragraph-too-large", `${path}.sourceText`, "Paragraph exceeds the configured code-unit limit."));
  }
  if (!Number.isSafeInteger(p.contentRevision) || p.contentRevision < 1) errors.push(issue("invalid-content-revision", `${path}.contentRevision`, "Content revision must be a positive safe integer."));
  if (!isValidTimestamp(p.createdAt)) errors.push(issue("invalid-timestamp", `${path}.createdAt`, "Expected a canonical UTC timestamp."));
  if (!isValidTimestamp(p.updatedAt)) errors.push(issue("invalid-timestamp", `${path}.updatedAt`, "Expected a canonical UTC timestamp."));
  if (isValidTimestamp(p.createdAt) && isValidTimestamp(p.updatedAt) && Date.parse(p.updatedAt) < Date.parse(p.createdAt)) {
    errors.push(issue("invalid-timestamp-order", path, "updatedAt cannot precede createdAt."));
  }
  if (errors.some(item => item.path === `${path}.schemaVersion` || item.path === `${path}.id` || item.path === `${path}.sourceText` || item.path === `${path}.contentRevision` || item.path === `${path}.createdAt` || item.path === `${path}.updatedAt`)) return null;
  return { ...p };
}

export function validateParagraph(input, options = {}) {
  const errors = [];
  const limits = getLimits(options?.limits, errors);
  let value = null;
  try { value = validateParagraphRecord(input, "paragraph", limits, errors); }
  catch { errors.push(issue("malformed-input", "paragraph", "Could not safely inspect paragraph input.")); }
  return result(errors.length === 0, value, errors);
}

function normalizeProgress(input, paragraphId, currentRevision, path, errors, warnings) {
  const p = recordValues(input, PROGRESS_KEYS, PROGRESS_KEYS, path, errors);
  if (!p) return null;
  if (p.paragraphId !== paragraphId) errors.push(issue("progress-id-mismatch", `${path}.paragraphId`, "Progress paragraph ID must match its map key."));
  if (!Number.isSafeInteger(p.contentRevision) || p.contentRevision < 1) errors.push(issue("invalid-content-revision", `${path}.contentRevision`, "Progress revision must be a positive safe integer."));
  if (p.status !== "memorized" && p.status !== "not_memorized") errors.push(issue("invalid-progress-status", `${path}.status`, "Unsupported progress status."));
  if (p.completedAt !== null && !isValidTimestamp(p.completedAt)) errors.push(issue("invalid-timestamp", `${path}.completedAt`, "Expected a canonical UTC timestamp or null."));
  if (p.status === "memorized" && !isValidTimestamp(p.completedAt)) errors.push(issue("invalid-completion-time", `${path}.completedAt`, "Memorized progress requires a completion timestamp."));
  if (p.status === "not_memorized" && p.completedAt !== null) errors.push(issue("invalid-completion-time", `${path}.completedAt`, "Unmemorized progress cannot have a completion timestamp."));
  if (errors.some(item => item.path.startsWith(path))) return null;
  if (p.contentRevision !== currentRevision) {
    warnings.push(issue("stale-progress-invalidated", path, "Progress was reset because its content revision no longer matches."));
    return { paragraphId, contentRevision: currentRevision, status: "not_memorized", completedAt: null };
  }
  return { ...p };
}

function validateExpressionRecord(input, path, limits, warnings, errors) {
  const expression = recordValues(input, EXPRESSION_KEYS, EXPRESSION_REQUIRED_KEYS, path, errors);
  if (!expression) return null;
  if (expression.schemaVersion !== EXPRESSION_SCHEMA_VERSION) errors.push(issue("unknown-schema-version", `${path}.schemaVersion`, "Unsupported expression schema version."));
  if (!isUuid(expression.id)) errors.push(issue("invalid-id", `${path}.id`, "Expected a UUID v4 expression ID."));
  if (expression.title !== null && (typeof expression.title !== "string" || expression.title.trim().length === 0 || expression.title.length > limits.maxTitleCodeUnits)) {
    errors.push(issue("invalid-title", `${path}.title`, "Title must be null or nonblank text within the configured limit."));
  }
  if (!isValidTimestamp(expression.createdAt)) errors.push(issue("invalid-timestamp", `${path}.createdAt`, "Expected a canonical UTC timestamp."));
  if (!isValidTimestamp(expression.updatedAt)) errors.push(issue("invalid-timestamp", `${path}.updatedAt`, "Expected a canonical UTC timestamp."));
  if (isValidTimestamp(expression.createdAt) && isValidTimestamp(expression.updatedAt) && Date.parse(expression.updatedAt) < Date.parse(expression.createdAt)) {
    errors.push(issue("invalid-timestamp-order", path, "updatedAt cannot precede createdAt."));
  }
  let memory = null;
  try {
    memory = normalizeReview(expression.memory ?? null, expression.updatedAt);
  } catch {
    errors.push(issue("invalid-memory", `${path}.memory`, "Expression review metadata is invalid."));
  }
  const paragraphsRecord = recordValues(expression.paragraphsById, null, [], `${path}.paragraphsById`, errors);
  const progressRecord = recordValues(expression.progressByParagraphId, null, [], `${path}.progressByParagraphId`, errors);
  if (!Array.isArray(expression.paragraphOrder)) errors.push(issue("invalid-order", `${path}.paragraphOrder`, "Paragraph order must be an array of IDs."));
  const paragraphEntries = [];
  if (paragraphsRecord) {
    for (const [key, value] of Object.entries(paragraphsRecord)) {
      if (!isUuid(key)) errors.push(issue("invalid-id", `${path}.paragraphsById.${key}`, "Paragraph map key must be a UUID v4."));
      const paragraph = validateParagraphRecord(value, `${path}.paragraphsById.${key}`, limits, errors);
      if (paragraph) {
        if (paragraph.id !== key) errors.push(issue("paragraph-key-mismatch", `${path}.paragraphsById.${key}.id`, "Paragraph ID must match its map key."));
        paragraphEntries.push([key, paragraph]);
      }
    }
  }
  if (paragraphEntries.length < 1 || paragraphEntries.length > limits.maxParagraphs) {
    errors.push(issue("invalid-paragraph-count", `${path}.paragraphsById`, `Expression must contain 1 to ${limits.maxParagraphs} paragraphs.`));
  }
  if (Array.isArray(expression.paragraphOrder)) {
    const seen = new Set();
    for (let index = 0; index < expression.paragraphOrder.length; index++) {
      const id = expression.paragraphOrder[index];
      if (!isUuid(id)) errors.push(issue("invalid-order-id", `${path}.paragraphOrder[${index}]`, "Order entries must be UUID v4 IDs."));
      else if (seen.has(id)) errors.push(issue("duplicate-order-id", `${path}.paragraphOrder[${index}]`, "Paragraph order cannot contain duplicate IDs."));
      else if (!paragraphsRecord || !Object.hasOwn(paragraphsRecord, id)) errors.push(issue("unknown-order-id", `${path}.paragraphOrder[${index}]`, "Paragraph order references an unknown paragraph."));
      seen.add(id);
    }
    if (paragraphsRecord && expression.paragraphOrder.length !== Object.keys(paragraphsRecord).length) {
      errors.push(issue("incomplete-order", `${path}.paragraphOrder`, "Paragraph order must reference every paragraph exactly once."));
    }
  }
  let progressByParagraphId = null;
  if (progressRecord && paragraphsRecord) {
    progressByParagraphId = {};
    for (const id of Object.keys(paragraphsRecord)) {
      if (!Object.hasOwn(progressRecord, id)) {
        errors.push(issue("missing-progress", `${path}.progressByParagraphId.${id}`, "Every paragraph requires a progress record."));
        continue;
      }
      const paragraph = paragraphEntries.find(([key]) => key === id)?.[1];
      if (!paragraph) continue;
      const progress = normalizeProgress(progressRecord[id], id, paragraph.contentRevision, `${path}.progressByParagraphId.${id}`, errors, warnings);
      if (progress) progressByParagraphId[id] = progress;
    }
    for (const id of Object.keys(progressRecord)) {
      if (!Object.hasOwn(paragraphsRecord, id)) errors.push(issue("orphan-progress", `${path}.progressByParagraphId.${id}`, "Progress references a missing paragraph."));
    }
  }
  let textBytes = expression.title === null ? 0 : utf8Length(expression.title);
  for (const [, paragraph] of paragraphEntries) textBytes += utf8Length(paragraph.sourceText);
  if (textBytes > limits.maxExpressionTextBytes) errors.push(issue("expression-too-large", path, "Expression text exceeds the configured UTF-8 size limit."));
  const localErrors = errors.filter(item => item.path === path || item.path.startsWith(`${path}.`));
  if (localErrors.length) return null;
  const paragraphsById = {};
  for (const [id, paragraph] of paragraphEntries) paragraphsById[id] = paragraph;
  return {
    schemaVersion: EXPRESSION_SCHEMA_VERSION,
    id: expression.id,
    title: expression.title,
    createdAt: expression.createdAt,
    updatedAt: expression.updatedAt,
    paragraphsById,
    paragraphOrder: [...expression.paragraphOrder],
    progressByParagraphId,
    memory
  };
}

export function validateExpression(input, options = {}) {
  const errors = [];
  const warnings = [];
  const limits = getLimits(options?.limits, errors);
  let value = null;
  try { value = validateExpressionRecord(input, "expression", limits, warnings, errors); }
  catch { errors.push(issue("malformed-input", "expression", "Could not safely inspect expression input.")); }
  return result(errors.length === 0, value, errors, warnings);
}

function makeProgress(paragraphId, contentRevision, status = "not_memorized", completedAt = null) {
  return { paragraphId, contentRevision, status, completedAt };
}

export function createParagraph(options = {}) {
  if (options.schemaVersion !== undefined && options.schemaVersion !== PARAGRAPH_SCHEMA_VERSION) throw new TypeError("Unsupported paragraph schema version.");
  const now = options.now ?? safeNow();
  const candidate = {
    schemaVersion: PARAGRAPH_SCHEMA_VERSION,
    id: options.id ?? createId(),
    sourceText: options.sourceText,
    contentRevision: options.contentRevision ?? 1,
    createdAt: options.createdAt ?? now,
    updatedAt: options.updatedAt ?? now
  };
  return failConstructor("Paragraph", validateParagraph(candidate, { limits: options.limits }));
}

export function createExpression(options = {}) {
  if (options.schemaVersion !== undefined && options.schemaVersion !== EXPRESSION_SCHEMA_VERSION) throw new TypeError("Unsupported expression schema version.");
  const now = options.now ?? safeNow();
  const id = options.id ?? createId();
  const entries = Array.isArray(options.paragraphs)
    ? options.paragraphs.map(paragraph => [paragraph?.id, paragraph])
    : Object.entries(options.paragraphsById ?? {});
  if (!entries.length) throw new TypeError("Expression requires at least one paragraph.");
  const paragraphsById = {};
  for (const [key, value] of entries) {
    const paragraph = validateParagraph(value, { limits: options.limits });
    if (!paragraph.ok) failConstructor("Paragraph", paragraph);
    const paragraphId = paragraph.value.id;
    if (key !== paragraphId) throw new TypeError("Paragraph map key must match paragraph ID.");
    if (Object.hasOwn(paragraphsById, paragraphId)) throw new TypeError("Paragraph IDs must be unique.");
    paragraphsById[paragraphId] = paragraph.value;
  }
  const paragraphOrder = options.paragraphOrder === undefined ? entries.map(([key]) => key) : [...options.paragraphOrder];
  const progressByParagraphId = {};
  for (const paragraphId of Object.keys(paragraphsById)) {
    progressByParagraphId[paragraphId] = options.progressByParagraphId?.[paragraphId]
      ? { ...options.progressByParagraphId[paragraphId] }
      : makeProgress(paragraphId, paragraphsById[paragraphId].contentRevision);
  }
  const candidate = {
    schemaVersion: EXPRESSION_SCHEMA_VERSION,
    id,
    title: options.title ?? null,
    createdAt: options.createdAt ?? now,
    updatedAt: options.updatedAt ?? now,
    paragraphsById,
    paragraphOrder,
    progressByParagraphId,
    memory: options.memory ?? createReviewState(now)
  };
  return failConstructor("Expression", validateExpression(candidate, { limits: options.limits }));
}

export function createLibrary(options = {}) {
  if (options.schemaVersion !== undefined && options.schemaVersion !== LIBRARY_SCHEMA_VERSION) throw new TypeError("Unsupported library schema version.");
  const candidate = {
    schemaVersion: LIBRARY_SCHEMA_VERSION,
    updatedAt: options.updatedAt ?? options.now ?? safeNow(),
    expressions: options.expressions ?? [],
    deletedExpressions: options.deletedExpressions ?? []
  };
  return failConstructor("Expression library", validateLibrary(candidate, { limits: options.limits }));
}

export function validateLibrary(input, options = {}) {
  const errors = [];
  const warnings = [];
  const limits = getLimits(options?.limits, errors);
  let value = null;
  try {
    const library = recordValues(input, LIBRARY_KEYS, LIBRARY_KEYS, "library", errors);
    if (!library) return result(false, null, errors, warnings);
    if (library.schemaVersion !== LIBRARY_SCHEMA_VERSION) errors.push(issue("unknown-schema-version", "library.schemaVersion", "Unsupported library schema version."));
    if (!isValidTimestamp(library.updatedAt)) errors.push(issue("invalid-timestamp", "library.updatedAt", "Expected a canonical UTC timestamp."));
    if (!Array.isArray(library.expressions)) errors.push(issue("invalid-expressions", "library.expressions", "Expressions must be an array."));
    if (!Array.isArray(library.deletedExpressions)) errors.push(issue("invalid-deletions", "library.deletedExpressions", "Deletion records must be an array."));
    const expressions = [];
    const expressionIds = new Set();
    if (Array.isArray(library.expressions)) {
      if (library.expressions.length > limits.maxExpressions) errors.push(issue("too-many-expressions", "library.expressions", "Expression count exceeds the configured limit."));
      for (let index = 0; index < library.expressions.length; index++) {
        const expression = validateExpressionRecord(library.expressions[index], `library.expressions[${index}]`, limits, warnings, errors);
        if (expression) {
          if (expressionIds.has(expression.id)) errors.push(issue("duplicate-expression-id", `library.expressions[${index}].id`, "Expression IDs must be unique."));
          expressionIds.add(expression.id);
          expressions.push(expression);
        }
      }
    }
    const deletedExpressions = [];
    const deletedIds = new Set();
    if (Array.isArray(library.deletedExpressions)) {
      for (let index = 0; index < library.deletedExpressions.length; index++) {
        const path = `library.deletedExpressions[${index}]`;
        const deletion = recordValues(library.deletedExpressions[index], ["id", "deletedAt"], ["id", "deletedAt"], path, errors);
        if (!deletion) continue;
        if (!isUuid(deletion.id)) errors.push(issue("invalid-id", `${path}.id`, "Deletion ID must be a UUID v4."));
        if (!isValidTimestamp(deletion.deletedAt)) errors.push(issue("invalid-timestamp", `${path}.deletedAt`, "Expected a canonical UTC timestamp."));
        if (deletedIds.has(deletion.id) || expressionIds.has(deletion.id)) errors.push(issue("duplicate-deletion-id", `${path}.id`, "Deletion IDs cannot duplicate another library record."));
        deletedIds.add(deletion.id);
        deletedExpressions.push({ id: deletion.id, deletedAt: deletion.deletedAt });
      }
    }
    value = { schemaVersion: LIBRARY_SCHEMA_VERSION, updatedAt: library.updatedAt, expressions, deletedExpressions };
    if (utf8Length(JSON.stringify(value)) > limits.maxLibraryBytes) errors.push(issue("library-too-large", "library", "Serialized library exceeds the configured UTF-8 size limit."));
  } catch {
    errors.push(issue("malformed-input", "library", "Could not safely inspect library input."));
  }
  return result(errors.length === 0, value, errors, warnings);
}

export function reconcileExpressionParagraphs(input, nextParagraphs, options = {}) {
  const validated = validateExpression(input, { limits: options.limits });
  if (!validated.ok) return failConstructor("Expression", validated);
  if (!Array.isArray(nextParagraphs)) throw new TypeError("nextParagraphs must be an array.");
  const now = options.updatedAt ?? options.now ?? safeNow();
  if (!isValidTimestamp(now)) throw new TypeError("updatedAt must be a canonical UTC timestamp.");
  const current = validated.value;
  const paragraphsById = {};
  const progressByParagraphId = {};
  const paragraphOrder = [];
  for (const candidate of nextParagraphs) {
    const checked = validateParagraph(candidate, { limits: options.limits });
    if (!checked.ok) return failConstructor("Paragraph", checked);
    const supplied = checked.value;
    const id = supplied.id;
    if (Object.hasOwn(paragraphsById, id)) throw new TypeError("Paragraph IDs must be unique.");
    const old = current.paragraphsById[id];
    if (!old) {
      paragraphsById[id] = supplied;
      progressByParagraphId[id] = makeProgress(id, supplied.contentRevision);
    } else if (old.sourceText === supplied.sourceText) {
      paragraphsById[id] = old;
      progressByParagraphId[id] = current.progressByParagraphId[id];
    } else {
      const changed = {
        ...supplied,
        createdAt: old.createdAt,
        updatedAt: now,
        contentRevision: old.contentRevision + 1
      };
      paragraphsById[id] = changed;
      progressByParagraphId[id] = makeProgress(id, changed.contentRevision);
    }
    paragraphOrder.push(id);
  }
  const reconciled = {
    ...current,
    updatedAt: now,
    paragraphsById,
    paragraphOrder,
    progressByParagraphId
  };
  return failConstructor("Reconciled expression", validateExpression(reconciled, { limits: options.limits }));
}

export function updateExpressionMemory(input, memory, updatedAt = safeNow()) {
  const validated = validateExpression(input);
  if (!validated.ok) return failConstructor("Expression", validated);
  if (!isValidTimestamp(updatedAt)) throw new TypeError("updatedAt must be a canonical UTC timestamp.");
  let normalized;
  try { normalized = normalizeReview(memory, updatedAt); }
  catch { throw new TypeError("Expression memory metadata is invalid."); }
  const expression = { ...validated.value, memory: normalized, updatedAt };
  return failConstructor("Updated expression memory", validateExpression(expression));
}

export function completeParagraph(input, paragraphId, completedAt = safeNow()) {
  const validated = validateExpression(input);
  if (!validated.ok) return failConstructor("Expression", validated);
  if (!Object.hasOwn(validated.value.paragraphsById, paragraphId)) throw new TypeError("Unknown paragraph ID.");
  if (!isValidTimestamp(completedAt)) throw new TypeError("completedAt must be a canonical UTC timestamp.");
  const expression = validated.value;
  expression.progressByParagraphId[paragraphId] = makeProgress(paragraphId, expression.paragraphsById[paragraphId].contentRevision, "memorized", completedAt);
  expression.updatedAt = completedAt;
  return failConstructor("Completed expression", validateExpression(expression));
}
