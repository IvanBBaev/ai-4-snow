# CHORE-023 — review record

- **Template:** review-record v1
- **Item:** CHORE-023 — `0.1.0-rc.1` goes to npm: the release workflow and the public package metadata
- **Class:** security (the item's review class)
- **Paths:** `.github/workflows/release.yml`, `package.json`, `package-lock.json`, `scripts/ci-tier.mjs`, `test/repo-hygiene.test.js`, `CHANGELOG.md`, `README.md`, `SECURITY.md`, `docs/RELEASING.md`, `docs/DECISIONS.md`, `docs/BACKLOG.md`, `docs/OPEN-QUESTIONS.md`, `docs/threat-model.md`, `docs/ROADMAP.md`, `docs/backlog/**`
- **Reviewer:** independent review (not the implementer)
- **Reviewed commit:** 1297d2135be085b19202bae1810b06cc3164088d
- **Reviewed patch-id:** `d6faa7d6ffbc86a2c0ca44528ae5042894adb1b4`
- **Verdict:** approve

| Round | Patch-id | Findings | Resolution |
| ----- | -------- | -------- | ---------- |
| 1     | 5c398a6bf6e5 | changes. 3 medium: the test of `release.yml` left several of its protections unpinned; the release steps in RELEASING failed for this version and pushed a commit without a green `gate`; its one-time setup contradicted OD-82. 2 low: the deleted rule survived in B-505, B-511 and the dependencies of five items; the threat model said that nothing is published | the test pins the workflow's head, each job's keys, the one line that reads a secret and three steps in full; the release steps and the setup are rewritten; the remains are removed; the threat model is updated |
| 2     | 419f75686a68 | approve. 2 low, neither blocks: an extra step in the publish job would pass the test; RELEASING's introduction reserves `npm version` to the owner, while step 2 lets a contributor run it on a branch | left for a follow-up |
| 3     | 2355ae99fbe0 | approve (delta: the macOS story leg moves to Intel runners). 2 low, neither blocks: the comment says "for hours" where the review saw two attempts; B-159's original spec still names `macos-latest` | none needed: nightly runs of the same day were cancelled too; the spec is history |
| 4     | 2fd5c5538868 | approve (follow-up to round 2, after the merge: the publish job's three steps are pinned and RELEASING's introduction agrees with step 2). 2 low in the new check: a step written with a bare dash passed, and the inputs of the two `uses` steps were free. 1 low from before: a job whose key is written another way was not seen | the test compares the whole publish job and the list of jobs |
| 5     | d6faa7d6ffbc | approve (delta). 2 low, both from before: keys placed after the steps of `build` and `github-release` pass; so does an extra step in `build` | left for a follow-up |

Checked: the publish path, the permissions, the action pins, the settings of the `release` environment, the tarball's 294 files, a dry run of the publish command, and 17 wrong versions
of `release.yml` in a copy, each caught in round 2.
In round 3: nothing else depends on that leg's label, the label is valid, the nightly still runs the story tests on arm64, and the gate still needs the leg.
In rounds 4 and 5: changed copies of `release.yml`, each caught in round 5 but for the two findings left and another SHA of the same action, which the test leaves free by design.
Not covered: whether the story tests fit their 3 minutes on Intel, a real run on GitHub Actions, the OIDC exchange, the publish itself, and the whole suite, which is the gate's.
