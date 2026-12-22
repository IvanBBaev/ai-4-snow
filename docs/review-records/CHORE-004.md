# CHORE-004 — review record

- **Template:** review-record v1
- **Item:** CHORE-004 — `backlog.mjs check` refuses a `done <sha>` that HEAD's history lacks, and names the work commit of the same subject
- **Class:** standard (the item's review class)
- **Paths:** `scripts/backlog.mjs`, `test/backlog.test.js`, CONTRIBUTING.md, docs/backlog/CHORE-004.md
- **Reviewer:** independent review (not the implementer)
- **Reviewed commit:** 4f6f7530
- **Reviewed patch-id:** `04e3e30da5ea89f1e7cba513752c5a49e4d24697`
- **Verdict:** approve

| Round | Patch-id     | Findings | Resolution |
| ----- | ------------ | -------- | ---------- |
| 1     | f7a7f390d6cd | approve. `check` passed in an independent clone on all 868 status files, main's 354 done SHAs included; `test/backlog.test.js` passed 22 of 22; a mutation that turns the check off fails the new test; a depth-1 clone skips with the note and exits 0; an item's own `done` commit on its branch passes, and so does `done` re-run after a rebase; `cut` behaves as before on the shared `historyOf`; no path or line-ending dependency for Windows; the docs and the Outcome match the code. Low: `ci.yml`'s comment on the `check` job's `fetch-depth: 0` does not name CHORE-004, so a shallow `check` job would turn the check into a skip unnoticed. Nits: a later 7-character prefix collision in HEAD's history fails an old item's line, as `cut` already does, and the message says to write the longer SHA; the no-repository test assumes the temporary folder is outside a work tree, as other tests of the file do. | The low finding is outside the item's files: reported to the planning session, not changed here. The nits are accepted as they are. |
| 2     | 04e3e30da5ea | approve, no findings. Delta after a red Windows run: the test's fixture had no `.gitattributes`, so a checkout with autocrlf on wrote `docs/ROADMAP.md` with CRLF and its table read as stale. Only the fixture changed, and it now keeps LF as the repository does. With autocrlf on, the new test fails on the earlier version with the error of the Windows run and passes on this one; no test that uses the fixture checks less. | None needed. |
