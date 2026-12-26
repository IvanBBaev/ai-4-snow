# CHORE-023 — review record

- **Template:** review-record v1
- **Item:** CHORE-023 — `0.1.0-rc.1` goes to npm: the release workflow and the public package metadata
- **Class:** security (the item's review class)
- **Paths:** `.github/workflows/release.yml`, `package.json`, `package-lock.json`, `scripts/ci-tier.mjs`, `test/repo-hygiene.test.js`, `CHANGELOG.md`, `README.md`, `SECURITY.md`, `docs/RELEASING.md`, `docs/DECISIONS.md`, `docs/BACKLOG.md`, `docs/OPEN-QUESTIONS.md`, `docs/threat-model.md`, `docs/ROADMAP.md`, `docs/backlog/**`
- **Reviewer:** independent review (not the implementer)
- **Reviewed commit:** 562b83fb
- **Reviewed patch-id:** `2355ae99fbe077289e9a2f05369d68d817715048`
- **Verdict:** approve

| Round | Patch-id | Findings | Resolution |
| ----- | -------- | -------- | ---------- |
| 1     | 5c398a6bf6e5 | changes. 3 medium: the test of `release.yml` left several of its protections unpinned; the release steps in RELEASING failed for this version and pushed a commit without a green `gate`; its one-time setup contradicted OD-82. 2 low: the deleted rule survived in B-505, B-511 and the dependencies of five items; the threat model said that nothing is published | the test pins the workflow's head, each job's keys, the one line that reads a secret and three steps in full; the release steps and the setup are rewritten; the remains are removed; the threat model is updated |
| 2     | 419f75686a68 | approve. 2 low, neither blocks: an extra step in the publish job would pass the test; RELEASING's introduction reserves `npm version` to the owner, while step 2 lets a contributor run it on a branch | left for a follow-up |
| 3     | 2355ae99fbe0 | approve (delta: the macOS story leg moves to Intel runners). 2 low, neither blocks: the comment says "for hours" where the review saw two attempts; B-159's original spec still names `macos-latest` | none needed: nightly runs of the same day were cancelled too; the spec is history |

Checked: the publish path, the permissions, the action pins, the settings of the `release` environment, the tarball's 294 files, a dry run of the publish command, and 17 wrong versions
of `release.yml` in a copy, each caught in round 2.
In round 3: nothing else depends on that leg's label, the label is valid, the nightly still runs the story tests on arm64, and the gate still needs the leg.
Not covered: whether the story tests fit their 3 minutes on Intel, a real run on GitHub Actions, the OIDC exchange, the publish itself, and the whole suite, which is the gate's.
