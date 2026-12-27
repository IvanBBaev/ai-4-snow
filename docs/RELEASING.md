# Releasing ai-4-snow

**Every publish, every tag and every shared tarball needs the owner's explicit go**, given for
that version. Nobody else, and no agent, creates or pushes a `v*` tag, approves the `release`
environment, runs `npm publish`, moves an npm dist-tag or hands a tarball to someone outside the
project. After the go, a contributor may set the version on a work branch, without a tag
([Cutting a release](#cutting-a-release), step 2).

## Where things stand

- The first version is `0.1.0-rc.1`, on the dist-tag `next`, on the owner's go of 2026-12-26
  ([OD-82](DECISIONS.md)). OD-02 (IP / employer clearance) stays open; no release waits for it.
- **The licence is GPL-3.0-or-later** (OD-69), and the package is the public, unscoped `ai-4-snow` (OD-65).
- `.github/workflows/release.yml` publishes a `v*` tag after the owner's approval. It does less than
  B-506 specifies: it makes no SBOM and does not check that the tag is signed. B-506 stays open for these.
- The first version is published with the secret `NPM_TOKEN`, since npm takes a trusted publisher only
  for a package that exists. After it, add the trusted publisher (One-time setup, step 4) and delete the secret.

## Versioning

- SemVer. While on 0.x, a breaking change to the CLI or to the output contract bumps the minor
  version. The output contract carries its own version (`"v": 1`).
- Pre-releases are `x.y.z-rc.N`. They go to the npm dist-tag `next`; plain versions go to
  `latest`. A version reaches `next` before `latest`.
- [CHANGELOG.md](../CHANGELOG.md) follows Keep a Changelog and is written by hand. Every
  released version has its own section.

## One-time setup (owner only)

Steps 4 and 5 are what `release.yml` needs. Steps 1 to 3 belong to the 1.0 publication, and no release
candidate waits for them (OD-82).

1. Record the rest of OD-03 (the name check) in `docs/DECISIONS.md`.
2. B-504 and B-505: the publication from a fresh history.
3. B-508 and the rest of B-506.
4. On npmjs.com, with two-factor authentication on the account: own the package name chosen in
   OD-03 (and any typo names OD-03 asks to reserve), and add a **trusted publisher** for it:
   this GitHub repository, workflow file `release.yml`, environment `release`. The
   `NPM_TOKEN` secret of the first version is deleted then. Until then it belongs in the `release`
   environment and not in the repository's secrets, which a workflow on any pushed branch can read.
5. In the GitHub repository settings:
   - create the Environment `release` with the owner as the **required reviewer**, and allow
     only `v*` tags to deploy to it;
   - add a tag ruleset so that only the owner can create, move or delete `v*` tags;
   - protect `main` and require the CI check `gate` ([CONTRIBUTING → CI](../CONTRIBUTING.md#ci)).

## Cutting a release

Steps marked **(owner)** are manual and only the owner does them. The rest may be prepared by a
contributor on a normal branch.

1. **(owner)** Give the go for the version, e.g. `0.9.0-rc.1` or `1.0.0`.
2. On a work branch, through the normal workflow:
   - set the version: `npm version 0.9.0-rc.1 --no-git-tag-version`;
   - move the `[Unreleased]` entries of `CHANGELOG.md` into a new `## [x.y.z] - YYYY-MM-DD` section;
   - run `npm run check` and `npm run pack:smoke` locally, and check `npm pack --dry-run`: the file list
     must be what the sources give (`test/support/pack-list.mjs`, with the names in
     `test/pack-files.txt`; also checked by `npm test`).
3. Once that commit is `main`'s tip with a green `gate`, dispatch `nightly.yml` on `main` (Actions →
   Nightly → Run workflow) and wait for it to pass: the full matrix and every pack-smoke shell, which
   a push no longer runs.
4. **(owner)** Tag that commit and push only the tag:

   ```sh
   git tag -a v0.9.0-rc.1 -m v0.9.0-rc.1 <sha>
   git push origin v0.9.0-rc.1
   ```

5. The `v*` tag starts `release.yml`:
   1. **build** checks that the commit is on `main` with a green `gate`, and that the tag, the
      `package.json` version, `ai-4-snow --version` and a `CHANGELOG.md` section agree; then it runs
      the pack smoke and packs the tarball. A dispatch of the workflow stops here.
   2. **publish** waits for approval in the `release` environment, then publishes that tarball with
      provenance, to `next` for a version with `-` and to `latest` otherwise.
   3. **github-release** creates the GitHub Release with the tarball and its SHA-256.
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
