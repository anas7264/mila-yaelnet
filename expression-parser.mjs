import { DEFAULT_LIMITS, createId, createParagraph, isUuid, isValidTimestamp, validateParagraph } from "./expression-model.mjs";

function failure(code, message, details = {}) {
  return { code, message, ...details };
}

function optionsFor(options = {}) {
  const limits = { ...DEFAULT_LIMITS };
  if (options.limits !== undefined) {
    if (!options.limits || typeof options.limits !== "object" || Array.isArray(options.limits)) {
      return { error: failure("invalid-limits", "Limits must be a plain object.") };
    }
    const proto = Object.getPrototypeOf(options.limits);
    if (proto !== Object.prototype && proto !== null) return { error: failure("invalid-limits", "Limits must be a plain object.") };
    for (const key of Reflect.ownKeys(options.limits)) {
      if (typeof key !== "string" || !Object.hasOwn(DEFAULT_LIMITS, key)) return { error: failure("invalid-limits", "Unknown limit key.") };
      const descriptor = Object.getOwnPropertyDescriptor(options.limits, key);
      if (!descriptor || !Object.hasOwn(descriptor, "value") || !Number.isSafeInteger(descriptor.value) || descriptor.value < 1) {
        return { error: failure("invalid-limits", `Invalid limit: ${key}.`) };
      }
      limits[key] = descriptor.value;
    }
  }
  const makeId = options.createId ?? createId;
  const now = options.now ?? new Date().toISOString();
  if (typeof makeId !== "function") return { error: failure("invalid-id-generator", "createId must be a function.") };
  if (typeof now !== "string" || !isValidTimestamp(now)) return { error: failure("invalid-timestamp", "now must be a canonical UTC timestamp.") };
  return { limits, makeId, now };
}

function hasWordCharacter(text) {
  return /[^\s\p{P}]/u.test(text);
}

function validateTextLine(sourceText, line, limits) {
  if (sourceText.length > limits.maxParagraphCodeUnits) {
    return failure("paragraph-too-large", "Paragraph exceeds the configured code-unit limit.", { line });
  }
  if (!hasWordCharacter(sourceText)) {
    return failure("punctuation-only-paragraph", "Paragraph must contain text beyond whitespace and punctuation.", { line });
  }
  return null;
}

function createParsedParagraph(sourceText, options) {
  const id = options.makeId();
  if (!isUuid(id)) throw Object.assign(new TypeError("createId returned an invalid UUID v4."), { code: "invalid-id" });
  return createParagraph({ id, sourceText, createdAt: options.now, updatedAt: options.now, limits: options.limits });
}

export function parsePastedText(text, options = {}) {
  if (typeof text !== "string") return { ok: false, paragraphs: [], errors: [failure("invalid-input", "Pasted text must be a string.")] };
  const configured = optionsFor(options);
  if (configured.error) return { ok: false, paragraphs: [], errors: [configured.error] };
  const lines = text.split(/\r\n|\r|\n/);
  const paragraphs = [];
  const errors = [];
  let textBytes = 0;
  for (let index = 0; index < lines.length; index++) {
    const sourceText = lines[index];
    if (/^\s*$/u.test(sourceText)) continue;
    const problem = validateTextLine(sourceText, index + 1, configured.limits);
    if (problem) {
      errors.push(problem);
      continue;
    }
    if (paragraphs.length >= configured.limits.maxParagraphs) {
      errors.push(failure("too-many-paragraphs", "Expression exceeds the configured paragraph count limit."));
      break;
    }
    const lineBytes = new TextEncoder().encode(sourceText).byteLength;
    if (textBytes + lineBytes > configured.limits.maxExpressionTextBytes) {
      errors.push(failure("expression-too-large", "Expression text exceeds the configured UTF-8 size limit."));
      break;
    }
    try {
      paragraphs.push(createParsedParagraph(sourceText, configured));
      textBytes += lineBytes;
    } catch (error) {
      errors.push(failure(error.code ?? "invalid-paragraph", error.message, { line: index + 1 }));
    }
  }
  if (paragraphs.length === 0 && errors.length === 0) errors.push(failure("empty-expression", "At least one nonblank paragraph is required."));
  return { ok: errors.length === 0, paragraphs, errors };
}

export function splitParagraph(paragraph, offset, options = {}) {
  const configured = optionsFor(options);
  if (configured.error) return { ok: false, paragraphs: [], errors: [configured.error] };
  if (!paragraph || typeof paragraph.sourceText !== "string") {
    return { ok: false, paragraphs: [], errors: [failure("invalid-paragraph", "A paragraph with sourceText is required.")] };
  }
  const checkedParagraph = validateParagraph(paragraph, { limits: configured.limits });
  if (!checkedParagraph.ok) return { ok: false, paragraphs: [], errors: checkedParagraph.errors };
  if (!Number.isInteger(offset) || offset <= 0 || offset >= paragraph.sourceText.length) {
    return { ok: false, paragraphs: [], errors: [failure("invalid-split-offset", "Split offset must be inside the paragraph.")] };
  }
  const before = paragraph.sourceText.charCodeAt(offset - 1);
  const after = paragraph.sourceText.charCodeAt(offset);
  if (before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff) {
    return { ok: false, paragraphs: [], errors: [failure("split-invalid-unicode-boundary", "Split offset cannot divide a Unicode surrogate pair.")] };
  }
  const sources = [paragraph.sourceText.slice(0, offset), paragraph.sourceText.slice(offset)];
  const errors = sources.map((sourceText, index) => validateTextLine(sourceText, index + 1, configured.limits)).filter(Boolean);
  if (errors.length) return { ok: false, paragraphs: [], errors };
  try {
    const paragraphs = sources.map(sourceText => createParsedParagraph(sourceText, configured));
    if (paragraphs[0].id === paragraphs[1].id || paragraphs.some(item => item.id === paragraph.id)) {
      return { ok: false, paragraphs: [], errors: [failure("duplicate-id", "Split paragraph IDs must be fresh and unique.")] };
    }
    return { ok: true, paragraphs, errors: [] };
  } catch (error) {
    return { ok: false, paragraphs: [], errors: [failure(error.code ?? "invalid-paragraph", error.message)] };
  }
}

export function joinParagraphs(first, second, options = {}) {
  const configured = optionsFor(options);
  if (configured.error) return { ok: false, paragraph: null, errors: [configured.error] };
  if (!first || !second || typeof first.sourceText !== "string" || typeof second.sourceText !== "string") {
    return { ok: false, paragraph: null, errors: [failure("invalid-paragraph", "Two paragraphs with sourceText are required.")] };
  }
  const checkedFirst = validateParagraph(first, { limits: configured.limits });
  const checkedSecond = validateParagraph(second, { limits: configured.limits });
  if (!checkedFirst.ok || !checkedSecond.ok) return { ok: false, paragraph: null, errors: [...checkedFirst.errors, ...checkedSecond.errors] };
  const separator = options.separator === undefined ? "\n" : options.separator;
  if (typeof separator !== "string") return { ok: false, paragraph: null, errors: [failure("invalid-separator", "Separator must be a string.")] };
  const sourceText = first.sourceText + separator + second.sourceText;
  if (sourceText.length > configured.limits.maxParagraphCodeUnits) {
    return { ok: false, paragraph: null, errors: [failure("paragraph-too-large", "Joined paragraph exceeds the configured code-unit limit.")] };
  }
  try {
    return { ok: true, paragraph: createParsedParagraph(sourceText, configured), errors: [] };
  } catch (error) {
    return { ok: false, paragraph: null, errors: [failure(error.code ?? "invalid-paragraph", error.message)] };
  }
}

export function reorderParagraphs(paragraphs, orderedIds) {
  if (!Array.isArray(paragraphs) || !Array.isArray(orderedIds)) {
    return { ok: false, paragraphs: [], errors: [failure("invalid-order", "Paragraphs and order must be arrays.")] };
  }
  const byId = new Map();
  for (const paragraph of paragraphs) {
    if (!paragraph || !isUuid(paragraph.id) || byId.has(paragraph.id)) {
      return { ok: false, paragraphs: [], errors: [failure("invalid-paragraph-id", "Paragraphs require unique UUID v4 IDs.")] };
    }
    byId.set(paragraph.id, paragraph);
  }
  if (orderedIds.length !== byId.size || new Set(orderedIds).size !== orderedIds.length || orderedIds.some(id => !byId.has(id))) {
    return { ok: false, paragraphs: [], errors: [failure("invalid-order", "Order must be a unique complete permutation of paragraph IDs.")] };
  }
  return { ok: true, paragraphs: orderedIds.map(id => byId.get(id)), errors: [] };
}

export function assignExistingParagraphIds(newParagraphs, existingParagraphs) {
  if (!Array.isArray(newParagraphs) || !Array.isArray(existingParagraphs)) throw new TypeError("Paragraph collections must be arrays.");
  const queues = new Map();
  const existingIds = new Set();
  for (const paragraph of existingParagraphs) {
    if (!paragraph || typeof paragraph.sourceText !== "string" || !isUuid(paragraph.id) || existingIds.has(paragraph.id) || !validateParagraph(paragraph).ok) {
      throw new TypeError("Existing paragraphs must have valid unique IDs and source text.");
    }
    const queue = queues.get(paragraph.sourceText) ?? [];
    queue.push(paragraph);
    queues.set(paragraph.sourceText, queue);
  }
  const result = [];
  const usedIds = new Set();
  for (const paragraph of newParagraphs) {
    if (!paragraph || typeof paragraph.sourceText !== "string" || !isUuid(paragraph.id) || !validateParagraph(paragraph).ok) throw new TypeError("New paragraphs must be valid versioned records.");
    const matched = queues.get(paragraph.sourceText)?.shift();
    const assigned = matched ?? paragraph;
    if (usedIds.has(assigned.id)) throw new TypeError("Assigned paragraph IDs must be unique.");
    usedIds.add(assigned.id);
    result.push(assigned);
  }
  return result;
}
