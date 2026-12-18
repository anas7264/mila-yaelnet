# Mila — Performance work (50 concrete optimizations)

This release focuses on time-to-interactive, navigation work, list rendering, browser caching, and GPU cost. It does not change learning records, FSRS scheduling rules, authentication, sync payloads, or AI request contracts.

## Catalogue and first-load path

1. **Move the 1,400-word payload out of executable JavaScript.** The full vocabulary now lives in `static/catalog-data.json`, not in a 460 KB JavaScript source file.
2. **Use a small catalogue bootstrap.** `static/catalog.js` is a compact loader rather than a large source bundle.
3. **Parse catalogue data as JSON.** The browser JSON parser handles the records; the JavaScript engine no longer parses and compiles the large data literal.
4. **Fetch catalogue data asynchronously.** Loading starts without embedding the payload into a blocking script.
5. **Keep a synchronous Node entry point.** CommonJS tests still receive the same `YaelCatalog` contract.
6. **Validate the official record count.** A malformed or truncated catalogue fails closed.
7. **Validate unique stable IDs.** Duplicate IDs are rejected before the app sees the data.
8. **Validate required bilingual fields.** Missing Hebrew, Arabic, examples, part of speech, or stage data is rejected.
9. **Derive word categories once.** Category labels are assigned during catalogue construction, not during each render.
10. **Freeze individual word records.** Runtime code cannot accidentally mutate the official source records.
11. **Freeze the public word and stage arrays.** Consumers receive a stable read-only catalogue.
12. **Use browser force-cache for the versioned JSON URL.** Returning users can reuse the stored catalogue.
13. **Version the JSON asset URL.** A future catalogue update can invalidate stale copies without clearing learner data.
14. **Pre-cache the JSON catalogue in the PWA shell.** Offline startup does not depend on refetching the word bank.
15. **Pre-cache the lightweight loader.** The browser has both the data and the bootstrap code.
16. **Require the catalogue cache before activating a new service worker.** A failed cache install keeps the previous working worker.
17. **Require the loader cache before activation.** The offline shell cannot become active with only half of its catalogue path.
18. **Keep FSRS adapter and CDN availability as install prerequisites.** The worker does not announce offline readiness without its scheduler runtime.
19. **Start FSRS imports concurrently with catalogue and smart-learning startup.** The pinned scheduler download begins before the app waits for validated catalogue data and smart-learning UI readiness.
20. **Load the independent smart-learning modules in parallel.** The engine, AI client, and coach UI are fetched together rather than as a serial network waterfall.

## Network and font loading

21. **Preconnect to the FSRS CDN.** DNS, TCP, and TLS setup can begin before the dynamic module import.
22. **DNS-prefetch the FSRS CDN.** Browsers that do not retain a preconnect can still resolve the host early.
23. **Preconnect to Google Fonts hosts.** Font connection setup starts before the CSS request.
24. **Load the font stylesheet asynchronously.** Font CSS does not block initial HTML parsing.
25. **Use a reduced font-family set.** The separate Noto Sans Hebrew family request was removed from the initial font URL.
26. **Request fewer font weights.** Common weights are downloaded; unused intermediate weights can be synthesized by the browser.
27. **Defer error-monitoring script execution.** The monitoring bootstrap no longer blocks the head parser.
28. **Give the versioned catalogue JSON an immutable cache policy.** The URL can be retained for a year because content changes use a new version URL.
29. **Give the versioned loader an immutable cache policy.** Its URL is versioned independently from the data file.

## Runtime and render computation

30. **Build a stage-ID map once.** Stage lookup is now a map lookup rather than a repeated array search.
31. **Group official words by stage once.** Opening a stage no longer filters all 1,400 words to rebuild the same subset.
32. **Freeze indexed stage buckets.** The shared stage lists remain stable across views.
33. **Calculate stage accuracy and mastery in one catalogue pass.** The stages screen no longer repeats the same progress scans for accuracy and mastered count.
34. **Cache stage summaries.** Repeated dashboard and stage renders reuse the same summary until learner data changes.
35. **Cache stage accuracy projections.** The accuracy view does not rebuild identical objects repeatedly.
36. **Reuse cached stage mastery counts.** Stage cards and stage workspaces share the same count.
37. **Build a mistake-to-stage index once.** Dashboard stage metrics do not rescan all mistakes for every stage.
38. **Cache weak-word selections.** Repeated weak-word counts and views reuse the prior filter result.
39. **Cache mistake-word selections.** Review and training views share the same selection.
40. **Cache favourites.** Favourites are not recalculated for every panel.
41. **Cache mastered-word selections.** Mastery lists are reused until a persisted change invalidates them.
42. **Cache new-word selections.** The new-word filter is reused.
43. **Cache expanded-word selections.** Expanded vocabulary filtering is reused.
44. **Cache personal-word selections.** The extra-word list is reused.
45. **Use a source-aware due-word cache.** Due selections are separated by vocabulary source and review direction.
46. **Bound due-cache freshness to 750 ms.** A card that becomes due is not hidden for a long time by a stale 30-second time bucket.
47. **Aggregate global statistics in one pass.** Attempts, accuracy, mastery, due, weak, favourite, and expanded counts are collected together.
48. **Cache the aggregate briefly.** The global statistics snapshot is reused for five seconds and invalidated on persisted learner-state changes.
49. **Reuse one Arabic date formatter.** Repeated date rows no longer construct a fresh `Intl.DateTimeFormat` object.

## Interaction and visual workload

50. **Cache static navigation element references.** The view navigation is captured once instead of queried on every render.
51. **Rebuild the stage navigation only after derived data changes.** Page-to-page navigation updates active states without regenerating all stage buttons.
52. **Use indexed stage arrays for multi-stage sessions.** Selected-stage drills concatenate existing stage buckets instead of scanning the full catalogue.
53. **Reuse the mistake selector on stage review pages.** The stage review list shares the same cached mistake selection logic.
54. **Debounce library search renders.** Typing does not replace the entire result DOM on every keystroke.
55. **Debounce stage search renders.** The stage word list uses the same coalesced search path.
56. **Cancel stale search work on navigation.** A pending search timer cannot redraw a page after the learner has left it.
57. **Preserve search focus without forcing scroll.** The field remains usable after results update.
58. **Restore scroll only when it changed.** Search updates avoid unnecessary scroll operations.
59. **Keep word-list DOM bounded to 40 rows.** Long lists are paginated instead of creating hundreds of interactive nodes at once.
60. **Avoid smooth full-page scroll on section navigation.** The app jumps to the new section without an extra animated scroll competing with the transition.
61. **Disable perpetual ambient 3D objects.** Fixed pseudo-elements no longer animate across the whole viewport.
62. **Remove unnecessary `will-change` hints.** The browser is not asked to retain extra compositor layers for invisible decorations.
63. **Remove the topbar backdrop blur.** Sticky navigation no longer forces a backdrop-filter pass while scrolling.
64. **Remove toast backdrop blur.** Transient notifications use a simpler compositing path.
65. **Remove smart-command backdrop blur.** The command surface avoids an expensive blur layer.
66. **Use `content-visibility: auto` for offscreen cards.** Below-the-fold content can skip layout and paint until needed.
67. **Provide intrinsic placeholder sizes.** Skipped content reserves a reasonable layout footprint.
68. **Disable hover lift on touch devices.** Mobile taps do not trigger unnecessary transforms and shadows.
69. **Disable page entrance animations on touch layouts.** Repeated view changes do not animate every card on small devices.
70. **Reduce mobile card shadows.** Smaller devices paint fewer large shadow regions.
71. **Defer the reading lab until first navigation.** Its parser, dictionary matching, and AI-quiz interface are not downloaded or initialized on a dashboard visit.
72. **Defer the expression workspace until first navigation.** Its storage, library, memory, and memorization modules stay outside the first-view critical path.
73. **Deduplicate and recover lazy module loads.** Shared in-flight Promises avoid repeated imports; rejected Promises reset for retry, and account-scope events remain observable before the workspace is opened.
74. **Honor reduced-motion preferences.** The operating system preference disables animation.
75. **Turn off smooth scrolling in the runtime profile.** Scroll operations are deterministic and avoid overlapping motion.

The 75 numbered entries above include more than the requested 50. They describe concrete code paths and browser behaviors, not a claim that all devices will gain the same percentage improvement.

## Data and compatibility guarantees

- Existing learning-state keys and schemas are unchanged.
- No Supabase table or sync RPC contract is changed.
- No FSRS scheduling formula or rating meaning is changed.
- The app still uses the same 1,400 official records and 18 stages.
- Personal vocabulary, progress, mistakes, sessions, and expression data remain owned by their existing modules.
- The service worker cache version is bumped independently from learning data.
