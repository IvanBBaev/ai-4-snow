# Releasing ai-4-snow

**Every publish, every tag and every shared tarball needs the owner's explicit go**, given for
that version. Nobody else, and no agent, runs `npm version`, pushes a `v*` tag, approves the
`release` environment, runs `npm publish`, moves an npm dist-tag or hands a tarball to someone
outside the project.

## Where things stand

- Nothing has been published or tagged. `package.json` has `"private": true`, which makes
  `npm publish` refuse; it stays until the v1.0 cut (B-507).
- **The licence is GPL-3.0-or-later** (OD-69, which replaces OD-03's licence part): `LICENSE` and
  the `license` field exist (B-501). Distribution (public or private) and the package name stay open under OD-03, and
  OD-02 (IP / employer clearance) is open; see
  [DECISIONS → Open owner decisions](DECISIONS.md#open-owner-decisions). No step below may
  assume their answer. Releases carry an SBOM and npm provenance (B-506).
- OD-04 (employer identifiers in the docs and in the git history) must be settled, and B-504
  (identifier gate) and B-505 (fresh-history publication) done, before any repository or
  package becomes public.
- The release workflow `.github/workflows/release.yml` does not exist yet. B-506 builds it
  (it depends on OD-02, OD-03 and B-103); this document describes it as specified there and in
  [reviews/03 §5 "Release"](reviews/03-node-cli-engineer.md#release). Until it exists, testers
  get a tarball from `npm pack` (ROADMAP D1, "tarball first"), and only with the owner's go.

## Versioning

- SemVer. While on 0.x, a breaking change to the CLI or to the output contract bumps the minor
  version. The output contract carries its own version (`"v": 1`).
- Pre-releases are `x.y.z-rc.N`. They go to the npm dist-tag `next`; plain versions go to
  `latest`. A version reaches `next` before `latest`.
- [CHANGELOG.md](../CHANGELOG.md) follows Keep a Changelog and is written by hand. Every
  released version has its own section.

## One-time setup (owner only)

Each step is done once, by the owner, after the decisions it depends on.

1. Decide OD-02 and the rest of OD-03 (distribution and name), and record the answers in
   `docs/DECISIONS.md`.
2. Decide OD-04; then B-504 and B-505 are done, and the repository is published from the fresh
   history if OD-03 makes it public. npm provenance is attached only for a public repository.
3. Merge B-508 (package metadata per OD-03; the GPL-3.0-or-later licence is in already, B-501 and OD-69) and B-506
   (`release.yml`).
4. On npmjs.com, with two-factor authentication on the account: own the package name chosen in
   OD-03 (and any typo names OD-03 asks to reserve), and add a **trusted publisher** for it:
   this GitHub repository, workflow file `release.yml`, environment `release`. No `NPM_TOKEN`
   secret is created.
5. In the GitHub repository settings:
   - create the Environment `release` with the owner as the **required reviewer**, and allow
     only `v*` tags to deploy to it;
   - add a tag ruleset so that only the owner can create, move or delete `v*` tags;
   - protect `main` and require the CI check `gate` ([CONTRIBUTING → CI](../CONTRIBUTING.md#ci)).

## Cutting a release

Steps marked **(owner)** are manual and only the owner does them. The rest may be prepared by a
contributor on a normal branch.

1. **(owner)** Give the go for the version, e.g. `0.9.0-rc.1` or `1.0.0`.
2. On an up-to-date `main` with green CI:
   - move the `[Unreleased]` entries of `CHANGELOG.md` into a new
     `## [x.y.z] - YYYY-MM-DD` section, and merge that change through the normal workflow;
   - once that commit is `main`'s tip, dispatch `nightly.yml` on `main` (Actions → Nightly →
     Run workflow) and wait for it to pass: the full matrix and every pack-smoke shell, which a
     push no longer runs;
   - run `npm run check` and `npm run pack:smoke` locally;
   - check `npm pack --dry-run`: the file list must be what the sources give (`test/support/pack-list.mjs`,
     with the names in `test/pack-files.txt`; also checked by `npm test`).
3. **(owner)** Bump the version and create the tag (the working tree must be clean):

   ```sh
   npm version 0.9.0-rc.1        # or: npm version prerelease --preid rc / npm version 1.0.0
   ```

4. **(owner)** Push the commit and the tag:

   ```sh
   git push --follow-tags
   ```

5. The `v*` tag starts `release.yml` (B-506):
   1. **verify** runs the full matrix and every pack smoke, as `nightly.yml` does.
   2. **publish** runs on Node 24.x in the `release` environment and waits for approval.
      Its permissions are `id-token: write` and `contents: write`; every action is pinned by
      SHA.
   3. Guards before publishing: `npm ci`, `npm run check`; the tag equals the `package.json`
      version, which equals `ai-4-snow --version`; `private` is not set; `CHANGELOG.md` has a
      section for the version.
   4. `npm publish --provenance` through npm trusted publishing (OIDC), to the dist-tag `next`
      for a version with `-` and `latest` otherwise. Before B-507, a dry run
      (`npm publish --dry-run --provenance`, via `workflow_dispatch` or a test tag in a fork)
      proves the workflow.
   5. A GitHub Release with the tarball, its SHA-256 and the CHANGELOG section of the version.
6. **(owner)** Review the run and **approve the `release` environment**. Without this approval
   nothing is published.
7. **(owner)** Check the result:

   ```sh
   npm view ai-4-snow dist-tags
   npm install -g ai-4-snow@next   # or @latest; then ai-4-snow --version
   npm audit signatures
   ```

8. A plain version for `latest` follows only after the pre-release has been tried on `next`,
   and needs its own go (step 1 again).

## When a release goes wrong (owner only)

- Never reuse a version number; fix forward with a new version.
- Point a dist-tag back to the previous good version:
  `npm dist-tag add ai-4-snow@<good> latest` (or `next`).
- Mark a bad version: `npm deprecate ai-4-snow@<bad> "<reason>"`.
- `npm unpublish` is a last resort (npm allows it only for 72 hours after publishing) and only
  for a leaked secret or instance data. Treat such a leak as an incident first: rotate the
  credential, then remove the version.
- Never force-push, move or delete a published tag.

The package name `ai-4-snow` in the commands above stands for the name chosen in OD-03.
