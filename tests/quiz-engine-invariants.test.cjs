"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const Quiz = require("../static/quiz-engine.js");

function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x100000000;
  };
}

function makeWords(count = 96) {
  return Array.from({ length: count }, (_, index) => ({
    id: "word-" + index,
    he: "מילה" + index,
    ar: "معنى" + index,
    stageId: "stage-" + (index % 4),
    source: "official",
    conceptGroup: "concept-" + index
  }));
}

for (const mode of ["he-ar", "ar-he"]) {
  test("quiz generation preserves target ownership and answer identity in " + mode, () => {
    const words = makeWords();
    const targets = words.filter(word => word.stageId === "stage-2");
    const byId = new Map(words.map(word => [word.id, word]));

    for (let seed = 1; seed <= 40; seed += 1) {
      const session = Quiz.buildSession(words, {
        targetWords: targets,
        distractorPool: words,
        count: "all",
        mode,
        optionCount: 4,
        shuffle: true,
        noRepeat: true,
        random: seededRandom(seed)
      });

      assert.equal(session.questions.length, targets.length, "all valid targets should produce questions");
      assert.equal(session.skippedCount, 0);
      assert.equal(session.sourceCount, targets.length);
      assert.equal(new Set(session.questions.map(question => question.targetWordId)).size, targets.length);

      for (const question of session.questions) {
        const target = byId.get(question.targetWordId);
        assert.ok(target, "every question target must exist in the vocabulary source");
        assert.equal(target.stageId, "stage-2", "a question target must remain inside the selected stage");
        assert.equal(question.correctWordId, question.targetWordId);
        assert.equal(question.mode, mode);
        assert.ok(question.choices.some(choice => choice.wordId === target.id));

        const ids = question.choices.map(choice => choice.wordId);
        assert.equal(new Set(ids).size, ids.length, "answer choices must not contain duplicate word IDs");
        assert.equal(ids.filter(id => id === target.id).length, 1, "the correct answer must occur exactly once");

        for (const choice of question.choices) {
          const word = byId.get(choice.wordId);
          assert.ok(word, "every choice must resolve to a vocabulary item");
          assert.equal(choice.text, word[mode === "ar-he" ? "he" : "ar"]);
        }

        const correct = question.choices.find(choice => choice.wordId === target.id);
        assert.equal(
          correct.text,
          target[mode === "ar-he" ? "he" : "ar"],
          "the displayed correct choice must match the target translation"
        );
      }
    }
  });
}

test("quiz question construction rejects ambiguous and insufficient distractor pools", () => {
  const target = { id: "a", he: "אור", ar: "نور / ضوء", conceptGroup: "light" };
  const ambiguous = { id: "b", he: "זוהר", ar: "ضوء", conceptGroup: "light" };
  const distinct = { id: "c", he: "מים", ar: "ماء", conceptGroup: "water" };
  const question = Quiz.buildQuestion(target, [target, ambiguous, distinct], {
    optionCount: 4,
    random: seededRandom(7)
  });
  assert.equal(question, null, "a question must not be emitted with fewer than four distinct answers");
});

test("quiz grading rejects answers not present in the question", () => {
  const question = Quiz.buildQuestion(
    { id: "target", he: "שלום", ar: "سلام" },
    [
      { id: "target", he: "שלום", ar: "سلام" },
      { id: "other", he: "מים", ar: "ماء" },
      { id: "third", he: "בית", ar: "بيت" },
      { id: "fourth", he: "יום", ar: "يوم" }
    ],
    { optionCount: 4, random: seededRandom(3) }
  );

  assert.ok(question);
  assert.equal(Quiz.gradeAnswer(question, "target").correct, true);
  assert.equal(Quiz.gradeAnswer(question, "other").correct, false);
  assert.equal(Quiz.gradeAnswer(question, "not-in-question").selectedWordId, null);
  assert.equal(Quiz.gradeAnswer(question, null).correct, false);
});

test("typed answer normalization handles Arabic diacritics, Hebrew niqqud, and aliases", () => {
  const arabic = Quiz.checkTypedAnswer(
    { ar: "مُفَصَّلًا / بالتفصيل" },
    "مفصلا",
    "he-ar"
  );
  const arabicAlias = Quiz.checkTypedAnswer(
    { ar: "مُفَصَّلًا / بالتفصيل" },
    "بِالتَّفْصِيل",
    "he-ar"
  );
  const hebrew = Quiz.checkTypedAnswer(
    { he: "בְּמֶשֶׁךְ / במשך" },
    "במשך",
    "ar-he"
  );

  assert.equal(arabic.correct, true);
  assert.equal(arabicAlias.correct, true);
  assert.equal(hebrew.correct, true);
  assert.equal(Quiz.checkTypedAnswer({ ar: "سبب" }, "   ", "he-ar").correct, false);
});

test("stage, direction, due, mistake, and favorites filters compose without widening scope", () => {
  const words = makeWords(12);
  const progress = {
    "word-1": { favorite: true, mastered: false, attempts: 1, correct: 0, mistakes: 1, fsrs: {
      "he-ar": { card: { dueAt: "2026-12-04T10:00:00.000Z" } }
    } },
    "word-5": { favorite: true, mastered: true, attempts: 3, correct: 3, mistakes: 0, fsrs: {
      "ar-he": { card: { dueAt: "2026-12-06T10:00:00.000Z" } }
    } }
  };

  const scoped = Quiz.filterWords(words, progress, {
    stageId: "stage-1",
    dueOnly: true,
    favoritesOnly: true,
    now: Date.parse("2026-12-05T10:00:00.000Z")
  });

  assert.deepEqual(scoped.map(word => word.id), ["word-1"]);
  const mistakes = Quiz.filterWords(words, { ...progress, mistakes: [{ wordId: "word-5" }] }, {
    stageIds: ["stage-1"],
    mistakesOnly: true
  });
  assert.deepEqual(mistakes.map(word => word.id).sort(), ["word-1", "word-5"]);
});

test("session count, no-repeat, and empty-source invariants hold at boundaries", () => {
  const words = makeWords(4);
  const repeated = Quiz.buildSession(words, {
    targetWords: words.slice(0, 2),
    distractorPool: words,
    count: 20,
    noRepeat: false,
    shuffle: false,
    random: seededRandom(99)
  });

  assert.equal(repeated.questions.length, 20);
  assert.ok(repeated.questions.every(question => ["word-0", "word-1"].includes(question.targetWordId)));

  const unique = Quiz.buildSession(words, {
    targetWords: words.slice(0, 2),
    distractorPool: words,
    count: 20,
    noRepeat: true,
    shuffle: false,
    random: seededRandom(99)
  });
  assert.equal(unique.questions.length, 2);
  assert.equal(new Set(unique.questions.map(question => question.targetWordId)).size, 2);

  const empty = Quiz.buildSession([], { count: "all", random: seededRandom(1) });
  assert.equal(empty.questions.length, 0);
  assert.equal(empty.skippedCount, 0);
});

test("session summary counts every submitted answer but de-duplicates repeated weak words", () => {
  const summary = Quiz.summarizeSession([
    { correct: true, targetWordId: "a" },
    { correct: false, targetWordId: "b" },
    { correct: false, targetWordId: "b" },
    { correct: true, targetWordId: "c" }
  ]);

  assert.deepEqual(summary, {
    total: 4,
    correct: 2,
    incorrect: 2,
    accuracy: 50,
    wrongWordIds: ["b"]
  });
});


test("Arabic-to-Hebrew choices are four unique Hebrew translations", () => {
  const words = makeWords(20);
  const question = Quiz.buildQuestion(words[0], words, { mode: "ar-he", random: seededRandom(11) });
  assert.ok(question);
  assert.equal(question.mode, "ar-he");
  assert.equal(question.prompt, words[0].ar);
  assert.equal(question.choices.length, 4);
  assert.equal(new Set(question.choices.map(choice => Quiz.normalizeText(choice.text))).size, 4);
  assert.ok(question.choices.every(choice => words.some(word => word.id === choice.wordId && word.he === choice.text)));
});

test("two-word answers only receive two-word distractors in either direction", () => {
  const words = [
    { id: "target", he: "בית ספר", ar: "مدرسة عامة" },
    { id: "one", he: "בית גדול", ar: "منزل كبير" },
    { id: "two", he: "ספר לימוד", ar: "كتاب دراسي" },
    { id: "three", he: "חדר אוכל", ar: "غرفة طعام" },
    { id: "four", he: "יום הולדת", ar: "عيد ميلاد" },
    { id: "single", he: "שלום", ar: "سلام" }
  ];
  for (const mode of ["he-ar", "ar-he"]) {
    const question = Quiz.buildQuestion(words[0], words, { mode, random: seededRandom(19) });
    assert.ok(question);
    assert.equal(question.choices.length, 4);
    for (const choice of question.choices) {
      assert.equal(choice.text.trim().split(/\s+/u).length, 2);
    }
  }
});

test("stage scope is preferred and broader pool is used only when scope is insufficient", () => {
  const target = { id: "target", he: "מילת יעד", ar: "كلمة هدف", stageId: "s1" };
  const scoped = [
    target,
    { id: "s1a", he: "מילה אחת", ar: "معنى واحد", stageId: "s1" },
    { id: "s1b", he: "מילה שתיים", ar: "معنى اثنان", stageId: "s1" },
    { id: "s1c", he: "מילה שלוש", ar: "معنى ثلاثة", stageId: "s1" }
  ];
  const broader = [...scoped,
    { id: "s2a", he: "מילה ארבע", ar: "معنى أربعة", stageId: "s2" },
    { id: "s2b", he: "מילה חמש", ar: "معنى خمسة", stageId: "s2" }
  ];
  const exact = Quiz.buildQuestion(target, broader, { scopeWords: scoped, random: seededRandom(31) });
  assert.ok(exact);
  assert.ok(exact.choices.every(choice => broader.find(word => word.id === choice.wordId).stageId === "s1"));

  const fallback = Quiz.buildQuestion(target, broader, { scopeWords: scoped.slice(0, 2), random: seededRandom(31) });
  assert.ok(fallback);
  assert.ok(fallback.warnings.length > 0);
  assert.equal(fallback.choices.length, 4);
});

test("distractor order varies across sessions and seeds", () => {
  const words = makeWords(30);
  const first = Quiz.buildQuestion(words[0], words, { random: seededRandom(1) });
  const second = Quiz.buildQuestion(words[0], words, { random: seededRandom(2) });
  assert.ok(first && second);
  assert.notDeepEqual(first.choices.map(choice => choice.wordId), second.choices.map(choice => choice.wordId));
});
