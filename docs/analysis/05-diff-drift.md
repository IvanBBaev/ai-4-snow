# Analysis design 05 — Diff and drift (L3)

Part of [DESIGN-INSTANCE-ANALYSIS.md](../DESIGN-INSTANCE-ANALYSIS.md). Design only.

---

## 1. Use cases

| # | Question | Compare |
|---|---|---|
| U1 | What changed on this instance since last week / before and after a deployment? | snapshot ↔ snapshot (same instance) |
| U2 | What does dev have that test does not (promotion readiness)? | instance ↔ instance |
| U3 | Is prod drifting from test (hotfixes made directly in prod)? | instance ↔ instance |
| U4 | What did the upgrade change? | snapshot before ↔ after (build tags differ) |
| U5 | Which findings appeared / were fixed? | findings run ↔ run (doc 02 §5) |

## 2. Command

```
ai-4-snow kb diff <A> <B> [--scopes glob] [--datasets list] [--format md|json|both]
                          [--ignore-platform] [--out <dir>]
  A, B := <instance>                (its latest snapshot)
        | <instance>@<snapshot-id>   (a specific snapshot)
        | <instance>@-1              (the one before latest)
```

Offline: works on local snapshots only.

## 3. Keys and matching

| Dataset | Primary key (same instance) | Cross-instance key |
|---|---|---|
| tables | name | name |
| fields | table + field | table + field |
| overrides | table + field + base_table | same |
| choices | table + field + value | same |
| code datasets, ACLs, policies, jobs, flows, notifications, … | sys_id | sys_id, then natural key fallback (§3.1) |
| roles | sys_id | name |
| properties | name | name |
| scopes / store apps / plugins | scope / id | scope / id |

### 3.1 Cross-instance fallback

Records promoted by update sets or app installs keep their sys_id, so sys_id matches across
instances. Records created independently on each instance (hotfixes, manual config) have
different sys_ids → fallback natural keys: BR `table+name+when`, SI `api_name`, client script
`table+name+type`, UI action `table+action_name|name`, ACL `name+type+operation`, job `name`,
flow `name+scope`, notification `table+name`. A fallback match is labelled `matched-by-name`.

## 4. Change classification

| Class | Meaning |
|---|---|
| added / removed | key only on one side |
| modified | same key, compared columns differ → list of changed columns with old → new |
| code-changed | `hash` differs (code bodies diffed when both snapshots have `code/`) |
| moved | same sys_id, different scope or table |
| renamed | same sys_id, different name |
| activated / deactivated | `active` flipped (reported separately — high signal) |

Ignored columns (noise): `sys_updated_on`, `sys_updated_by`, `sys_mod_count`, `sequence`
reorders in choices (reported only if `--strict`), row counts (reported as % change only if
> 10 % and `--with-counts`).

## 5. Output

### 5.1 `diff.md`

```
# Diff example@2026-12-05 → example@2026-12-12
Build: same (glide-australia-…)  ·  Scopes: x_nuvo_*

## Summary
| Area | Added | Removed | Modified | Code changed |
| Tables | 2 | 0 | 1 | – |
| Fields | 14 | 1 | 6 | – |
| Business rules | 3 | 0 | 2 | 4 |
…

## Applications
### x_nuvo_cs — OT Security
- Tables added: x_nuvo_cs_…  (link)
- Fields modified: x_nuvo_cs_asset_vulnerability.risk_score: max_length 40 → 100
- Business rule "Calc risk" (before, 100): code changed (+12 −3)  [diff]
- ACL x_nuvo_cs_….* write: roles x_nuvo_cs.admin → x_nuvo_cs.admin, x_nuvo_cs.editor
…
## Deactivated / activated
## Security-relevant changes (ACLs, roles, public pages, REST auth, properties)
## Platform (plugins, store apps, build)
```

Security-relevant changes are always listed in their own section regardless of scope filter.

### 5.2 `diff.json`

`{ a, b, summary, changes: [{ dataset, key, class, scope, columns: {col: [old, new]}, links }] }`
— consumed by `document` (`changes.md`) and by agents.

### 5.3 Code diffs

When both sides have `code/`, `diff/code/<scope>/<type>/<name>.diff` unified diffs
(normalized line endings); `diff.md` links them. Without code: only "hash changed".

## 6. Instance-to-instance specifics

- Profiles must point to different hosts; protected instances are compared only from their
  existing snapshots (diff never triggers a scan).
- `--ignore-platform` hides differences in ServiceNow-vendor scopes and plugins (useful when
  dev and test are on different patch levels).
- Build tags differ → the summary warns that platform-level differences are expected and
  groups them under "Platform".

## 7. Acceptance criteria

1. Diff of a snapshot with itself → empty.
2. Synthetic fixtures covering every class in §4 produce exactly those classes.
3. Cross-instance fixture with a hotfix created separately on both sides → `matched-by-name`.
4. The validation instance's snapshot ↔ snapshot diff for `x_nuvo_*` < 10 s.
