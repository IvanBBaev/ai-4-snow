# CHORE-017 — review record

- **Template:** review-record v1
- **Item:** CHORE-017 — The cold-start budgets scale by a runner's speed up to three times
- **Class:** standard (the item's review class; none of its paths is listed in `review-paths.txt`)
- **Paths:** `test/support/timing.mjs`, `test/analyzer/cold-calibration.test.js`, `test/analyzer/cold-start.perf.js`, `CONTRIBUTING.md`, `docs/DECISIONS.md`, `docs/BACKLOG.md`, `docs/OPEN-QUESTIONS.md`, `docs/ROADMAP.md`, `docs/backlog/**`
- **Reviewer:** independent review (not the implementer)
- **Reviewed commit:** 55910b00
- **Reviewed patch-id:** `4e26b75ed804299145aaa71e62824b30202a588a`
- **Verdict:** approve

| Round | Patch-id | Findings | Resolution |
| ----- | -------- | -------- | ---------- |
| 1     | ed0f9d7c68da | approve (the code alone). 1 note, no change asked: the last criterion (the next nightly prints its factors) can be shown only after the merge | the Outcome names it as pending |
| 2     | 153ee0491b9e | changes (the plan commit with OD-80, and the item's Outcome). 1 medium: OD-79 (E19-Q7) says that the budgets' scaling stays, and OD-80 (E20-Q3) changes it without naming OD-79 as amended. 3 low: FIX-328's spec says that a pipe in the place of a spill object or an installed skill file holds a command, though those reads ask first whether the file is a regular one; the specs of FIX-302 and FIX-328 state FIX-318 as landed, which it is not on this branch; FIX-324's spec gives the unfixed gap's trigger in more detail than its class, and says "of that script" where the rule judges each record | OD-79 is named in OD-80's Amends and Affects and marked in its Status and at E19-Q7; FIX-328 says which files are opened with a wait and which are asked first; FIX-318 is named as the dependency; FIX-324 is described by its limit, for that record |
| 3     | 4e26b75ed804 | approve (delta: round 2's fixes, in `docs/BACKLOG.md` and `docs/DECISIONS.md` only). 1 low, no change needed to land: FIX-328's Sources and known issue list the files opened with a wait without the default instance's name (`src/config.ts`), which is one too | none needed here: FIX-328's Files name it, so the item covers it |

Checked in round 1: each criterion and each point of the spec against the diff; the 250 and 1,000 ms budgets, `COLD_REFERENCE` and the Windows floor are unchanged;
`test/analyzer/cold-calibration.test.js` on Node 24.15.0; in a copy, nine wrong versions of the two functions, each caught: a clamp of 2, of 2.96 and of 4, no lower
clamp, no upper clamp, no Windows floor, a Windows budget fixed at twice, one that is twice the factor, and a budget cut to twice off Windows; ESLint and Prettier on the three
test files; a search for other text that gives the old clamp as current, with none found.
`test/analyzer/cold-start.perf.js` was run once on a machine under heavy load: it is over both budgets there (338.7 ms of 252.1, 1,198.6 of 1,036.9) at factors of 1.01 and
1.04, where the old and the new clamp give the same budgets, so it says nothing against the change and is no evidence that the budgets hold.
In round 2: the code's patch-id is the same before and after the rebase; the Outcome against the code and round 1's run; OD-80 against OD-31, OD-33, OD-61, OD-75, OD-77, OD-78 and
OD-79; the causes named in FIX-302 and FIX-321 to FIX-328 against the source, and FIX-302's also against FIX-318's branch; a pipe in the place of a spill object, which is refused at once;
the added text searched for hosts, names and personal data, none found; `backlog.mjs check`, `decisions.mjs lint`, `review-gate.mjs lint`, and the tests of the backlog, the decisions,
the review gate, the retired claims, the repository's hygiene and the calibration (79 pass) on Node 24.15.0.
In round 3: the whole difference of the two commits and the plan's message; the code's patch-id, the same as in round 1; `backlog.mjs check`, `decisions.mjs lint`, `review-gate.mjs lint`
and the five test files of the docs (76 pass) on Node 24.15.0.
Not covered: the measured times and memory of FIX-321 and FIX-325 to FIX-327, the Windows fault of FIX-322 and the figures of nightly run 51646139578, which were only read;
Windows and Linux; other Node versions; the whole suite, which is the gate's.
