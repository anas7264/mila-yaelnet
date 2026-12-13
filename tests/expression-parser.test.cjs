"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const parser = import("../static/expression-parser.mjs");
const NOW = "2026-12-10T12:00:00.000Z";
const IDS = [
  "20000000-0000-4000-8000-000000000001",
  "20000000-0000-4000-8000-000000000002",
  "20000000-0000-4000-8000-000000000003",
  "20000000-0000-4000-8000-000000000004",
  "20000000-0000-4000-8000-000000000005",
  "20000000-0000-4000-8000-000000000006"
];

function makeIdSequence(ids = IDS) {
  let index = 0;
  return () => ids[index++];
}

function paragraph(id, sourceText, contentRevision = 1) {
  return { schemaVersion: 1, id, sourceText, contentRevision, createdAt: NOW, updatedAt: NOW };
}

test("parsePastedText supports LF, CRLF, and CR while preserving retained content exactly", async () => {
  const { parsePastedText } = await parser;
  for (const separator of ["\n", "\r\n", "\r"]) {
    const input = `  שלום  ${separator}עולם!${separator} סוף `;
    const result = parsePastedText(input, { createId: makeIdSequence(), now: NOW });
    assert.equal(result.ok, true);
    assert.deepEqual(result.paragraphs.map(item => item.sourceText), ["  שלום  ", "עולם!", " סוף "]);
  }
});

test("blank whitespace separator lines are ignored without trimming neighboring paragraphs", async () => {
  const { parsePastedText } = await parser;
  const result = parsePastedText("  first \r\n \t\r\nsecond  ", { createId: makeIdSequence(), now: NOW });
  assert.equal(result.ok, true);
  assert.deepEqual(result.paragraphs.map(item => item.sourceText), ["  first ", "second  "]);
});

test("empty input and punctuation-only paragraphs return explicit validation errors", async () => {
  const { parsePastedText } = await parser;
  const empty = parsePastedText(" \r\n \t ");
  assert.equal(empty.ok, false);
  assert.ok(empty.errors.some(item => item.code === "empty-expression"));

  const punctuation = parsePastedText("שלום\n!!!\nעולם", { createId: makeIdSequence(), now: NOW });
  assert.equal(punctuation.ok, false);
  assert.ok(punctuation.errors.some(item => item.code === "punctuation-only-paragraph" && item.line === 2));
  assert.ok(punctuation.paragraphs.length < 3);
});

test("parser rejects invalid input and oversized paragraphs without returning a savable document", async () => {
  const { parsePastedText } = await parser;
  assert.equal(parsePastedText(null).ok, false);
  const oversized = parsePastedText("א".repeat(16001), { createId: makeIdSequence(), now: NOW });
  assert.equal(oversized.ok, false);
  assert.ok(oversized.errors.some(item => item.code === "paragraph-too-large"));
});

test("splitParagraph preserves both exact substrings and assigns fresh stable IDs", async () => {
  const { splitParagraph } = await parser;
  const original = paragraph(IDS[0], "  שלום, עולם  ");
  const result = splitParagraph(original, 8, { createId: makeIdSequence(IDS.slice(1)), now: NOW });
  assert.equal(result.ok, true);
  assert.deepEqual(result.paragraphs.map(item => item.sourceText), ["  שלום, ", "עולם  "]);
  assert.deepEqual(result.paragraphs.map(item => item.id), IDS.slice(1, 3));
  assert.equal(result.paragraphs[0].id === original.id, false);
});

test("splitParagraph rejects boundaries that create empty or punctuation-only content", async () => {
  const { splitParagraph } = await parser;
  assert.equal(splitParagraph(paragraph(IDS[0], "שלום"), 0).ok, false);
  assert.equal(splitParagraph(paragraph(IDS[0], "!!! שלום"), 4).ok, false);
});

test("joinParagraphs inserts only its explicit structural separator and never trims source", async () => {
  const { joinParagraphs } = await parser;
  const result = joinParagraphs(paragraph(IDS[0], " first "), paragraph(IDS[1], "second "), {
    createId: makeIdSequence(IDS.slice(2)), now: NOW
  });
  assert.equal(result.ok, true);
  assert.equal(result.paragraph.sourceText, " first \nsecond ");
  assert.equal(result.paragraph.id, IDS[2]);
});

test("reorderParagraphs requires an exact permutation and preserves object identity", async () => {
  const { reorderParagraphs } = await parser;
  const paragraphs = [paragraph(IDS[0], "one"), paragraph(IDS[1], "two"), paragraph(IDS[2], "three")];
  const result = reorderParagraphs(paragraphs, [IDS[2], IDS[0], IDS[1]]);
  assert.equal(result.ok, true);
  assert.deepEqual(result.paragraphs.map(item => item.id), [IDS[2], IDS[0], IDS[1]]);
  assert.equal(result.paragraphs[0], paragraphs[2]);
  assert.equal(reorderParagraphs(paragraphs, [IDS[0], IDS[0], IDS[2]]).ok, false);
  assert.equal(reorderParagraphs(paragraphs, [IDS[0], IDS[1]]).ok, false);
});

test("assignExistingParagraphIds preserves unchanged IDs and revisions by duplicate occurrence order", async () => {
  const { assignExistingParagraphIds, parsePastedText } = await parser;
  const old = [paragraph(IDS[0], "same", 3), paragraph(IDS[1], "middle", 2), paragraph(IDS[2], "same", 4)];
  const parsed = parsePastedText("same\nsame\nchanged", { createId: makeIdSequence(IDS.slice(3)), now: NOW });
  assert.equal(parsed.ok, true);
  const assigned = assignExistingParagraphIds(parsed.paragraphs, old);
  assert.deepEqual(assigned.map(item => item.id), [IDS[0], IDS[2], IDS[5]]);
  assert.deepEqual(assigned.map(item => item.contentRevision), [3, 4, 1]);
  assert.deepEqual(assigned.map(item => item.sourceText), ["same", "same", "changed"]);
});

test("paragraph IDs survive reorder and changed text receives a new ID when rematched", async () => {
  const { assignExistingParagraphIds, parsePastedText } = await parser;
  const old = [paragraph(IDS[0], "first"), paragraph(IDS[1], "second")];
  const parsed = parsePastedText("second\nfirst\nmodified", { createId: makeIdSequence(IDS.slice(2)), now: NOW });
  const assigned = assignExistingParagraphIds(parsed.paragraphs, old);
  assert.deepEqual(assigned.map(item => item.id), [IDS[1], IDS[0], IDS[4]]);
});
