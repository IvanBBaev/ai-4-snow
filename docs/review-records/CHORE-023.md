# CHORE-023 — review record

- **Template:** review-record v1
- **Item:** CHORE-023 — `0.1.0-rc.1` goes to npm: the release workflow and the public package metadata
- **Class:** security (the item's review class)
- **Paths:** `.github/workflows/release.yml`, `package.json`, `package-lock.json`, `test/repo-hygiene.test.js`, `CHANGELOG.md`, `README.md`, `SECURITY.md`, `docs/RELEASING.md`, `docs/DECISIONS.md`, `docs/BACKLOG.md`, `docs/OPEN-QUESTIONS.md`, `docs/threat-model.md`, `docs/ROADMAP.md`, `docs/backlog/**`
- **Reviewer:** independent review (not the implementer)
- **Reviewed commit:** 56bc5464
- **Reviewed patch-id:** `419f75686a68553c5c613b2a0ee3ae1ac8ce007e`
- **Verdict:** approve

| Round | Patch-id | Findings | Resolution |
| ----- | -------- | -------- | ---------- |
| 1     | 5c398a6bf6e5 | changes. 3 medium: the test of `release.yml` left several of its protections unpinned; the release steps in RELEASING failed for this version and pushed a commit without a green `gate`; its one-time setup contradicted OD-82. 2 low: the deleted rule survived in B-505, B-511 and the dependencies of five items; the threat model said that nothing is published | the test pins the workflow's head, each job's keys, the one line that reads a secret and three steps in full; the release steps and the setup are rewritten; the remains are removed; the threat model is updated |
| 2     | 419f75686a68 | approve. 2 low, neither blocks: an extra step in the publish job would pass the test; RELEASING's introduction reserves `npm version` to the owner, while step 2 lets a contributor run it on a branch | left for a follow-up |

Checked: the publish path, the permissions, the action pins, the settings of the `release` environment, the tarball's 294 files, a dry run of the publish command, and 17 wrong versions
of `release.yml` in a copy, each caught in round 2.
Not covered: a real run on GitHub Actions, the OIDC exchange, the publish itself, and the whole suite, which is the gate's.
