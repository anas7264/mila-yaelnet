# Mila: 50 performance improvements

This release targets actual work on the critical path, repeated render calculations, browser compositing, and optional workspaces. The list maps to code, not a promise of a particular millisecond improvement.

## Catalogue and startup

1. Move the 1,400-word corpus out of executable JavaScript into a dedicated JSON asset.
2. Keep the browser catalogue loader small rather than compiling the full dictionary as JavaScript.
3. Parse the vocabulary with the browser's native JSON parser instead of the JavaScript source parser.
4. Fetch the catalogue with the browser's HTTP cache enabled through `force-cache`.
5. Send that fetch with same-origin credentials only.
6. Reject non-success HTTP responses instead of treating them as an empty catalogue.
7. Validate the expected 1,400 source records before exposing a catalogue.
8. Validate uniqueness of all official word IDs before exposing the catalogue.
9. Validate required Hebrew, Arabic, examples, grammatical class, and stage fields.
10. Freeze catalogue records and stage metadata after validation.
11. Pre-cache the versioned JSON payload in the service-worker shell.
12. Increment the shell cache version when the optimized assets change.
13. Start catalogue retrieval in parallel with other required startup modules.

## Optional workspaces

14. Remove expression storage, library, session, memory, and UI imports from the initial HTML bootstrap.
15. Remove the contextual reading-lab import from the initial HTML bootstrap.
16. Load the reading lab only when its navigation item is opened.
17. Load the expression workspace only when its navigation item is opened.
18. Share one in-flight Promise when several actions request the expression workspace together.
19. Share one in-flight Promise when several actions request the reading lab together.
20. Clear failed lazy-load Promises so the learner can retry instead of reusing a rejected Promise forever.
21. Show an intentional loading state while an optional workspace is being fetched.
22. Show an actionable retry state if the optional workspace cannot be loaded.
23. Do not repaint a workspace after its request resolves if the learner has already navigated elsewhere.
24. Keep the authentication-scope listener active before lazy loading so account and guest boundaries are not lost.

## Rendering and derived learning data

25. Build a stage-ID lookup map once rather than repeatedly searching all 18 stages.
26. Build the official words-by-stage buckets once rather than repeatedly filtering all 1,400 records.
27. Calculate stage totals, attempts, correct answers, and mastery in one catalogue pass.
28. Cache the grouped stage summary until learning state changes.
29. Cache stage-accuracy results instead of rebuilding the same per-stage record arrays.
30. Reuse the cached stage-mastered count in stage cards.
31. Group mistakes by stage in one indexed pass.
32. Memoize weak-word filtering for each unchanged word-array snapshot.
33. Memoize mistake-word filtering for each unchanged word-array snapshot.
34. Memoize favorite-word filtering for each unchanged word-array snapshot.
35. Memoize mastered-word filtering for each unchanged word-array snapshot.
36. Memoize not-yet-attempted-word filtering for each unchanged word-array snapshot.
37. Cache due-word selection briefly by source and direction, with a short freshness window.
38. Calculate dashboard totals, weak words, favorites, due cards, and expanded-word totals in one pass.
39. Reuse the dashboard statistics snapshot briefly instead of recalculating on every small redraw.
40. Invalidate derived caches at the shared persistence boundary so stale counts do not survive saved changes.
41. Keep the static navigation-button references instead of querying the whole document on every render.
42. Rebuild the 18-stage sidebar markup only when derived learning data has changed.
43. Toggle the active stage class in place instead of replacing the entire stage-navigation subtree.
44. Reuse one Arabic date formatter instead of constructing an `Intl.DateTimeFormat` object for every date row.

## Navigation, fonts, and visual rendering

45. Defer last-page context persistence until after the navigation paint.
46. Coalesce repeated page-context writes into one short scheduled save.
47. Replace smooth animated page scrolling on every navigation with an immediate scroll reset.
48. Skip the scroll operation when the page is already at the top.
49. Run sidebar layout work only when a resize crosses the mobile/desktop breakpoint.
50. Mark the resize listener passive and avoid unnecessary work during continuous resizing.

### Additional rendering-cost reductions included with the 50

The premium visual system now avoids perpetual fixed 3D objects and their animation loops, removes the persistent `will-change: transform` hint, disables the dashboard pseudo-element animations, removes backdrop blurs from the sticky top bar and transient overlays, and uses `content-visibility: auto` with intrinsic-size hints for below-the-fold cards and panels. Touch layouts suppress hover transforms and heavy hover shadows. The Google Fonts stylesheet is preloaded asynchronously, and the unused third font family was removed from the requested font set and fallbacks.

## Integrity boundaries

These changes do not migrate learning data, change localStorage keys, rewrite FSRS cards, alter Supabase schemas, change AI prompts, or remove the offline caches for features that now load on demand.
