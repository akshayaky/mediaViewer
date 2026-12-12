# Veyview logo font fidelity

## Paste this goal into Antigravity

Work autonomously in the Veyview repository. Read `AGENTS.md` and `docs/ANTIGRAVITY_LOGO_FONT_GOAL.md`. Implement, measure and verify a general improvement to the logo-derived fonts used for Media Detail headings. The most important outcome is that **letters absent from the artwork look like they belong to the same typeface as letters present in it**. Preserve the distinctive shapes of letters actually in the logo. Show the improvement in compiled fonts at real heading sizes on unfamiliar words and styles.

Start with the evidence below. Reproduce the order sensitivity and empty component bank, establish an independent missing-letter baseline, then improve style transfer and candidate selection. Follow the staged plan through implementation, visual inspection and tests. Keep the best verified version working throughout. Use the remaining session efficiently. If time gets tight, finish the minimum milestone and verification before attempting extensions. Do not stop after proposing a plan.

## Evidence from the starting revision

At `acaf84a`, engine `0.4.0`, the latest commit included substantial logo work under a backdrop-related subject. Inspect the relevant diff only. Recheck current code in case HEAD moved. Preserve unrelated staged and unstaged changes, including media grid work. Do not stage, commit or push.

- All 19 tests in `src/tests/logoEngineIntegration.test.ts` passed locally. The source benchmark reported 96.7% assignment precision and recall, median trace silhouette IoU 0.990 and 12/12 expected eligibility decisions. It has 11 tuning fixtures and one holdout, drawn largely from the same 5×7 bitmaps. IoU here measures a trace against the selected crop. A wrong mask or a bad invented letter can still get an excellent score.
- Both assignment misses involved lowercase **i**. The benchmark compares tight ink bounds with a full cell using IoU above 0.25. A 16-pixel stem in an 80-pixel cell scores 0.20 even with correct height. Keep this historic metric for comparison. Add a separate ink-based check for stem and dot ownership. Never widen a real letter to satisfy a fixture.
- With each of the ten fixtures having at least four accepted glyphs, cyclically rotate the accepted array **after** extraction, keeping row metrics fixed. Call `completeAlphabet(rotated, out.estimatedMetrics, "Z", "heading", out.rowMetrics)`. Compare the route, `glyphs["90"].contours.map(c => c.commands)` and advance width. Eight fixtures changed route and Z geometry. For the touching-letter fixture widths were 593, 607 and 567 units. This is a controlled permutation test, not evidence of randomness across identical runs.
- `metrics.ts → glyphRecordToDualGlyph` supplies outlines and empty skeletons. `core-engine/src/decomposer.ts → decomposeDualGlyph` immediately returns without skeletons. I measured zero stems, bowls, arches and terminals in every one of those ten banks. Some style measurements still work. The adapted route in `donorPack.ts` uses four parameter profiles, the same constructor and an empty bank. Treat these as related models.
- In the DUNE bitmap example only 3 of 16 alphabetic positions in “OVERVIEW & SYNOPSIS” come from traced letters. This is why completion deserves the largest share of effort.

## 1. Establish a fair test before tuning — 20% of effort

Trace the active path through `src/hooks/useCompanionHeadingFont.ts`, `src/workers/companionFont.worker.ts`, `studio/packages/logo-engine/src/{index,metrics,completion,donorPack,compiler}.ts`, relevant core-engine functions, and `src/views/MediaDetailView.tsx` and its CSS. Vite resolves the studio source directly. The hook currently starts a fresh worker per visit. Keep the experiment on that path.

1. Create a repeatable, offline development benchmark. Capture current results **before** engine edits. Save a compact baseline, seeds, font identities, cases, environment and rerun command. Avoid rebuilding from a different branch or touching the user's index. Keep the existing benchmark intact.
2. Use independent reference fonts available locally for evaluation. Render a short source word to RGBA, pass only the pixels, title candidates and normal options into the engine, then compare unseen letters and headings with the same reference font. Keep font names, binaries and answers out of production matching. No runtime downloads or new services. Do not bundle system fonts. If a rasterizer is missing, use a local browser canvas harness with loaded FontFaces. Report any missing fonts and skipped coverage explicitly.
3. Aim for at least six visually distinct families with two entire families reserved for final evaluation. Include serif, geometric, condensed, heavy, italic and high-contrast examples as available. Keep relatives, weights, perturbations and derivatives in the same split. Freeze words and splits upfront. Use multiple disjoint source/target pairs, e.g. **HAND → VEX SPOT**, **MOTOR → CLASH**, **SILVER → GOTHAM**. Add lower/mixed case and short titles. Include the same word in different styles and different words in the same style.
4. Separate three questions. Did the engine assign the right ink to the right character? Did the compiled trace preserve that ink? How well did it predict never-seen letters? For the third, measure only code points absent from the source after case conversion. For internal leave-one-out diagnostics, remove every occurrence of the hidden character before fitting. Keep these diagnostics separate from the independent evaluation.
5. Use the compiled TTF for the primary comparison. Render both faces in a common coordinate system with one scale and baseline per face using observed letters. Preserve widths and sidebearings. Report per-family median unseen-letter ink IoU and the equal-weight average of family medians, plus contour distance normalized by cap height, advance error, worst cases and missing glyphs. Score missing predictions as zero IoU on the fixed eligible reference set. Track fallback and false acceptance separately. Do not improve results by dropping difficult examples.

## 2. Fix selection and transfer the actual style — 45%

**First make the comparison fair.** In `completion.ts`, the current validation takes the first three letters, normalizes each candidate's horizontal extent separately on a 32×32 grid, and compares candidates before final heading placement. Procedural and adapted widths are scored differently. Reuse the production candidate shaping and placement code for scoring. Use a shared scale and baseline, real bearings and a consistent advance penalty. Respect curves and holes. Bound raster work in the worker. Keep expensive comparisons in development.

- Test all distinct usable letters for short words. For long words use a deterministic, bounded sample spanning straight stems, bowls, diagonals and distinctive letters, weighted by evidence quality. Use stable tie-breaking throughout fitting. Permuting identical evidence must preserve the selected route and resulting glyph geometry. Sorting and keeping the first three alone is insufficient.
- Validate on new words. Record which letters were tested, error by feature, and the margin between candidates. Audit the existing donor preference and eligibility thresholds in `index.ts` if scoring changes. Keep a separate signal for artwork coherence so a scoring change cannot silently turn usable fonts into fallbacks.

**Then improve what the engine can draw.** Measure which traits survive from pixels through `style-dna.ts`, `constructor.ts`, `generator.ts` and TTF serialization. Start with one end-to-end improvement and compare it to selection alone.

- Prefer reliable measurements from contours, scanline runs or distance profiles. Infer normalized stem and crossbar thickness, contrast, slant, width by character class, cap/x-height ratio and crossbar height. Fit robustly across clean repeated observations. Give narrow letters, punctuation, shadows and partial splits appropriate influence. Avoid treating absent evidence as negative evidence.
- Implement at least one visible transfer of distinctive structure beyond weight. For example, fit the bowl curvature and counter proportions from O or D to C, G and P, or infer terminal and serif dimensions from repeated stem ends and apply them to unseen stems. Show a paired test where changing the source changes the relevant generated feature in the correct direction.
- Either recover clean reusable primitives for the component bank or pass reliable contour-derived parameters directly to the constructor. Verify that the winning route actually consumes them. Do not fill the bank with outline edges pretending to be centerlines. Check whether profile width scaling cancels during fitting and whether serif, outline and stencil flags affect the final ink.
- Keep one coherent family across a heading. Use bounded fitting with conservative defaults for sparse evidence. Preserve traced glyphs, case, counters, accents, dots, descenders, provenance and supported-character handling. Avoid inventing unsupported script coverage. Ensure shared changes preserve Studio's hand-drawn glyphs.

## 3. Generalize earlier fixes — 15%

The prior diff names examples in comments. No literal title dispatch was found in the reviewed engine code. Treat the following as hypotheses derived from those comments, not a recovered list of user reports or proof that the real artwork passed. Use original examples only if available locally. Build tests from unrelated words, varied scale, color and spacing. Pair every suspected failure with a case where the similar-looking feature must survive.

| Examples mentioned in code | General behavior to verify | Paired control |
| --- | --- | --- |
| Tacoma FD, Captain Marvel | Separate plaque, shield and highlights from the letter face | Preserve thin outlined letters and genuine multicolor ink |
| Avenue 5, Lucifer, Johnny English | Separate swashes, overlaps and stray objects using pixel ownership | Preserve italic overhang, attached strokes and dots |
| Dinner for Schmucks, ALAPPUZHA | Resolve stacked text and gently curved baselines | Preserve a real second row and size hierarchy |
| L2: E.M.P.U.R.A.A.N, DEADPOOL | Distinguish punctuation and symbols from dust or decoration | Keep meaningful periods, ampersands and detached accents |
| Aavesham, Premam | Reject illustration or splatter masquerading as text | Keep coherent distressed, stencil and outline lettering |

Change `masks.ts`, `alignment.ts` or `contourTracer.ts` only for measured errors. Prefer scale-relative evidence and competing hypotheses. Never branch on a title, URL, fixture ID, source dimensions, exact palette, hash or word-specific geometry. Do not replace working rules just because their comments cite a movie. Keep shape and color scoring separate.

## 4. Verify what users see and finish — 20%

- Build a local comparison sheet with source logo, reference heading where known, baseline TTF and improved TTF. Show traced and generated characters on a separate annotated row. Render “Overview & Synopsis”, “Top Cast Members”, “Seasons & Episode Guide (2 Seasons)” and one unseen phrase. Inspect monochrome first and then theme colors, at actual CSS sizes and enlarged. Check narrow layouts, spacing, clipping, baseline drift, fake bold, broken counters and accidental browser fallback. Verify the font loaded and check cmap coverage. Include the worst regression.
- Exercise the real `DEFAULT_HEADING_CHARSET`, worker eligibility, compilation, unsupported-character handling, feature flag and cleanup. Keep CPU work off the UI thread. Compare warmed median and p95 extraction plus compilation on the same inputs and machine, separate from network time. Aim for at most 20% p95 growth. Preserve pixel limits and cancellation. Bump the engine version for changed output. Avoid cache, database, scanner, backdrop and UI redesign work.
- Run the focused suite, new tests, original benchmark including mouse-drawn regression, independent evaluation, typecheck, full tests and frontend build. From the repository root on Windows use the following existing commands. Include one simple rerun command for any new harness.

~~~powershell
npm.cmd test -- src/tests/logoEngineIntegration.test.ts
node --input-type=module -e "import {createServer} from 'vite'; const server = await createServer({server:{middlewareMode:true,hmr:false,watch:null},appType:'custom',optimizeDeps:{noDiscovery:true,include:[]}}); try {await server.ssrLoadModule('/studio/packages/logo-engine/src/benchmark/runBenchmark.ts')} finally {await server.close()}"
npx.cmd tsc --noEmit
npm.cmd test
npm.cmd run build
~~~

### Acceptance and handoff

**Minimum milestone** — Baseline and independent evaluation are reproducible, the permutation test is stable across all ten cases, at least one previously missing style trait reaches the compiled output, and visual comparisons and regression tests are available. Finish this before optional experiments.

**Quality target** — Aim for at least +0.03 absolute mean family-median unseen-letter IoU on reserved families, with improved or stable outline distance and advance error, no increased fallback on valid cases and no new false acceptances on negatives. Keep all existing eligibility decisions, assignment scores, trace fidelity and integration tests stable. These are proposed targets. Report actual deltas, sample counts and limitations even if results miss them. Keep the holdout sealed until the candidate is selected. Never retune on it and call it unseen.

**If time remains** — Test one extra improvement on the tuning set before final evaluation, chosen from the largest measured errors. Candidates include repeated-letter consensus, distinctive stencil or outline transfer, and optical spacing. Compare baseline, selection-only and selection-plus-style on identical cases. Keep changes only when supported by measurements and inspection. Reserve the final fifth of the session for verification.

Return changed files, a concise before/after table, comparison sheet path, exact rerun commands, test outcomes, remaining failure classes and the next highest-value experiment. Explicitly distinguish synthetic tests, real artwork inspected and cases still unverified. If interrupted, leave a short checkpoint with completed work and the next command.
