# Story v1: the normative specification

## 1. Status

This file restates `docs/DECISIONS.md` (OD-29's four rules, OD-41…OD-45, OD-51…OD-60, R-01 and R-09
as amended, OD-32, OD-46) and decides nothing: the log wins, a disagreement is a defect fixed here
with a test, rules change only by a decision epoch (OD-57 I4-Q24), and a normative file named here
wins.

## 2. Shape, ladder and milestones

- A supervised story on an unprotected `synthetic` PDI, one scoped scratch application and a named set, never the validation instance: the agent proposes and executes, the person decides, the CLI enforces; the frame is an accident guard (OD-41 D1, D2; OD-45 D14).
- S0: data in the application's own table, stop and rollback rehearsed, uncounted; no story claim before S1 (OD-45 D14; OD-52 I4-Q5).
- S1, the first counted: `config` (three values in an existing choice field, its label and hint, a UI policy with `run_scripts=false` and two actions, an application property) and `data` (three rows); S2: the field and a business rule without script, after rehearsal; CODE-1: code after OD-35's four checks; 1.0: S0–S2, CODE-1 if those land (OD-51 I4-Q1; OD-57 I4-U18; OD-59 I4-Q32).
- The account, declared at `add`: one's own only on a single-user `synthetic` PDI, else `<user>.ai`; impersonation refused (OD-41 D8).
- Milestones `0.9-internal` → `story-v1` → `0.9-preview` → `1.0` → `1.1` (Gate B) → `1.x`; rung-0 the offline Story v0 on the fake runtime, via `main(argv, io, deps)`, never an environment switch; rung-1 the owner's S0 and S1; rung-2 three owner stories; rung-3 testers read and plan; rung-4 testers run S1-class stories; rung-5 the public preview; rung-6 1.0 (OD-51 I4-Q4; OD-59 I4-Q32).

## 3. Kinds and JS-IN-DATA

Kinds by stage, in `src/story/data/kinds.v1.json` (B-949). **Open (B-949):** each kind's tables.

- `v1`: `data`, rows of the application's own tables; `config`, its own records without script: choices, labels, hints, documentation, UI policies and their actions, non-security properties; no forms, lists, related lists or layout (OD-51 I4-Q1).
- `s2`: `schema:add-field`, `logic`, `tests` (OD-51 I4-Q1).
- `code-1`: `code`, X until CODE-1 (OD-51 I4-Q1).
- `off`: `schema`, `security-config`, `baseline`, `data-to-promote`, `integration`/`executors`, `exercise-scoped`, `tests:run`, `raw` (OD-51 I4-Q1).
- Reversibility stays OD-42's R1–R3; a kind is enabled only after its reversal is rehearsed on the PDI, never ad hoc for a counted story (OD-42 D7; OD-51 I4-Q1).
- JS-IN-DATA, in the change set's validator: `javascript:` in any value or query term makes the operation `code`; without script means no field of the nine Scripting Governance types (`condition_string` included) off its default and `advanced`, `run_scripts` off, by the preview's live read (OD-51 I4-U10; OD-52 I4-Q5).

## 4. Commands and the step loop

- `approval-key init`, `show`; `story frame <id> open`, `resume`, `close`; `story approve`: person only, refused by every recipe; `open` reads, `close` sweeps (OD-52 I4-Q7, I4-Q8).
- `story new`, `scratch`, `story status`, `story report`, `check`: auto-approved, no request; writes only into `.ai4snow/`; `check` only on files in `.ai4snow/` (OD-52 I4-Q7; OD-55 I4-U13).
- `story preview`, `story apply`, `story verify`: ask; one POST each; `apply` only of a signed card (OD-52 I4-Q7).
- `story stop`: anyone, auto-approved, no request (OD-55 I4-Q20, I4-U17).
- `history resolve <runId>`: asks; reads execution history (OD-52 I4-Q7).
- These 12 entries and `scratch` are the v1 surface; no agent verb shares the person's three prefixes; widening is a new signed revision (OD-52 I4-Q7).
- A step: preview → signature → apply → verify, 3 script POSTs; verify before the next preview (OD-52 I4-Q7).
- No wait verb: each story command returns one `next` and `await {who, command, why, until}` (`schemas/story-status.v1.json`, B-906); the agent ends its turn at the person's; a chat "signed" only wakes it; `story status` first after a resume or compaction (OD-55 I4-Q18).
- Signed decisions: `story approve <id> --decide <step> --as applied|failed|accepted|rolled-back --reason "…"` (OD-52 I4-Q7).

## 5. Formats

- Signed objects are typed and domain-separated, with known-answer vectors; **Open (B-902):** canonical JSON and `H(type, x)` (OD-53 I4-U9).
- `approval-key.v1` (B-913): Ed25519 under scrypt (`maxmem: 256 MiB`, parameters stored) and AES-256-GCM, at a pinned path that `AI4SNOW_*` and `XDG_*` never move; NEW KEY for 24 h (OD-41 D1; OD-53 I4-U9).
- `schemas/frame.v1.json` (B-908), signed: OD-41 D2's fields as amended, one application and one set by `sys_id`, and `reserved.delivery` (OD-41 D2; OD-54 I4-Q15).
- `schemas/changeset.v1.json` (B-909): literal; `insert`, its id the first 32 hex of `H("ai4snow/insert-id/v1", storyUid, table, ref)`, without instance or frame; `update` and `remove` by `sys_id` or `{ref}`; no `ensure`; `file` reserved; canonical stored values; `sys_*`, password, encrypted, journal and script fields, `javascript:` and masks refused before a card; a taken insert id needs this story's journaled insert, else `precondition: id-collision`; if PDI-8 fails, registry ids and sittings of independent cards (OD-52 I4-Q6, I4-Q10).
- The card: one kind, at most 10 operations, 40 lines and 2 KB, else `input: card-too-large` (exit 64); before → after, expected capture, reversibility; rules, flows, notifications and data policies "not evaluated"; "detects concurrent edits; not atomic"; escaped; the signature label (OD-42 D3; OD-51 I4-Q3; OD-52 I4-Q6; OD-54 I4-U5; OD-53 I4-U9).
- The signed line (`schemas/approval.v1.json`, B-914): `{cardHash, frameId, nonce, approvedAt, channel, keyFp}`, `latencyMs` local only; the card's hash binds frame, step, change set, `--file`s, parameters, the record manifest with `sys_mod_count`, verdict, instance, key and versions (OD-41 D1; OD-58 I4-Q31; OD-53 I4-C).
- The journal (data folder): append-only, fsynced, hash-chained, with an epoch, under LOCK-V2; frame events, plan and preview hashes, signed approvals, `intent`, `posting`, `void`, the ledger, capture, verification, refresh, stop, resume, rollback handles, decisions, a key re-init; no values (ids, counts, hashes, lengths; `HMAC(story.key)` per story) (OD-44 D13; OD-53 I4-C; OD-52 I4-Q6, I4-Q7; OD-55 I4-U7, I4-U17; OD-56 I4-Q23).
- **Open (B-907):** a `report` event and its writer: the log names none; `story report` writes no journal line (R-09; OD-55 I4-Q20).
- The trailer from S0: `story= frame= step= cp= jh= kfp=`, right before the wrapper's suffix, bound to the prelude's nonce; **Open (B-917):** the frame's hash in it (OD-56 I4-Q22; OD-41 D2).

## 6. States and refusals

- State is `fold(events)` over the journal with `decideStep`; one story in flight; one writer lease per instance and account (OD-41 D9).
- Frames: `active`, `paused`, `stopped`, `revoked`, `breached`, `expired`, `closed`; a step (one card) also passes `intent` and `posting` and may end `failed`, `unknown`, `unverified` or `void` (OD-41 D9; OD-51 I4-Q3; OD-53 I4-C).

Refusals and exits (R-01, OD-32), in B-279's table in `src/errors.ts`:

- Protected, production, CI, not `synthetic`, a kind that is off: no frame (OD-41 D2; OD-59 I4-Q32; OD-51 I4-Q1).
- Production missing or unreadable in a frame: `precondition: production-unknown`, exit 3 (OD-54 I4-Q14).
- Default, a foreign set or application, a session that differs on insert: `precondition: update-set` or `scope`, exit 3 (OD-43 D5; OD-54 I4-U12).
- No cross-scope table access: `precondition: table-access` before line 1 (OD-51 I4-Q2).
- Drift after the preview: `precondition: plan`, nonce-proven `ran: "no"`; the card void (OD-42 D3; OD-53 I4-C).
- An unsigned, spent, expired or mismatched card: refused, `ran: "no"` (OD-41 D1; OD-53 I4-C).
- An unresolved target or deferred effect: `precondition: frame`, exit 3 (OD-42 D7).
- A write-ahead line fails: `failure: "io"`, exit 2, no POST (OD-55 I4-U6).
- An operation fails: exit 1, `writesMayHaveCommitted`; no answer after the POST: exit 4, `ran: "unknown"`, resolved, never re-run, a new card (OD-32 C12; OD-41 D9).
- Any kind but `data` on a test role: `frame: env-role` (OD-45 D15).

## 7. Budget, cadence, frame life and horizon

- The frame's budget: 15 write runs, 50 records, 80 script POSTs (`sys.scripts.do`), each enforced and rebuilt from the journal under the lease; sign-ins reported, enforced from Gate B; one session per story command; spent: `failure: "budget"`, exit 3, a pause; only a signature raises it (OD-51 I4-Q3; OD-41 D4).
- **Open (B-922):** the room kept for reconciliation, and `--decide` when none is left (OD-51 I4-Q3; OD-52 I4-F2).
- Cadence: never zero, per step in v1, its counters reported; per phase only as the person's choice after 5 clean supervised stories with the kind (OD-52 I4-F2, I4-Q6; OD-51 I4-Q3).
- A frame lives 8 h, never extended in v1; after expiry only the CLI's reconciliation read runs, until the close; going on is a new signed revision once every phase is reconciled; the horizon is at most min(opening + 7 days, earliest `historyExpires` − 24 h, earliest `rollbackUntil` − 48 h), enforced by `story frame open` and `resume` (OD-52 I4-Q9).

## 8. Update sets and capture

- R-14 is closed: the CLI and the agent's scripts never switch the update set, the application or their preferences; the frame verifies. The person selects the set and completes it after the CLI's "ready to complete" report (captures, verification, nothing in Default or foreign sets, conflicts); promotion never (OD-43 D5).
- Every frame has a named in-progress set; v1 serves only update-set delivery (OD-51 I4-Q2; OD-54 I4-Q15).
- `before()` checks the session's application and set for every phase that inserts, else each target's application; the read-back compares `sys_scope` (OD-54 I4-U12; OD-43 D5).
- CHECK sweeps the in-progress sets by `sys_updated_on` and `sys_updated_by` into `captured`, `elsewhere`, `missing`, `unexpected`, and `notCapturable` for data; never `payload`; provisional until B-219d, by the instance's clock: attribution `[T0 − 5 s, T1 + 5 s]`, sweep `(T1 + 5 s, V]`, gap-free; one re-read after 10 s on `missing`; then p99 + 2 s (OD-52 I4-Q8; OD-54 I4-U11).
- A capture mismatch pauses the frame; `update_set` is never edited: the person saves the object again (OD-41 D9; OD-54 I4-U11).

Names: `src/story/data/capture-names.v1.json` (B-971): `<table>_<sys_id>`, except
`sys_dictionary`, `sys_documentation`, `sys_choice_set` and lists (OD-54 I4-U11). **Open (B-971):** the exact names.

## 9. The engine

- One engine applies the literal change set: deferred apply, compare-and-set on `sys_mod_count`, deterministic ids, a read-back, an effects ledger; one APPLY run per card, one history row, one rollback context; never `updateMultiple`, `sys_scope` writes or set management (OD-42 D3; OD-51 I4-Q3; OD-52 I4-Q6).
- It re-reads before each write, refuses unless `isValidRecord()` and not `isNewRecord()`, skips no-op updates, accepts `sys_mod_count` ≥ +1 with equal values, marks each operation, stops at the first failure, writes `update("ai4snow story=… op=…")` (OD-54 I4-U5).
- Evidence POSTs are golden templates with parameters only in `A4S.params`; an agent's script in a frame passes only the read-API list (B-967) (OD-53 I4-U20).

## 10. Approval, the sitting and the key's anchor

- `story approve` prints each pending card of one phase in full and signs each on its own: one passphrase, a code per card, no shared target, a dependent card only after its predecessor is verified; "observe, then sign" in the first S0; the first refusal, failure or unknown voids the sitting's other signed cards; an approval is reserved at `intent`, spent at `posting`; single use, 30 minutes (OD-51 I4-Q3; OD-53 I4-C).
- A chat "yes", consent in the first prompt included, never counts; person-only commands need a controlling terminal and warn on harness markers; the passphrase is the only factor; three wrong ones pause the frame; a lost key means `init` again (OD-41 D1; OD-53 I4-U9; OD-52 I4-Q6).
- The anchor: `keys=` in the PDI's `ai4snow.policy`, fail closed in `before()`; a key it lacks is `precondition: policy`, `reason: key` (OD-53 I4-Q11).
- `writes=story-only` on the story PDI's profile, set by a person-only command, and in its policy: every write there is a story step; elsewhere `run --write` is refused while a frame is active (OD-53 I4-Q12).

## 11. Stop and resume

- `story stop` writes a stop state and a journal event; commands check it before every POST and every 500 ms while waiting; the session's holder cancels within 3 s and logs out within 2 s, never "confirmed"; only the person resumes, signed, with `story frame <id> resume` (OD-55 I4-U17; OD-41 D9; OD-52 I4-Q7).
- An identity, build or policy change, a reconciliation mismatch and a vanished set or application pause; production turning `true` revokes; identity marks `stale=identity` (OD-41 D9; OD-54 I4-Q14; OD-56 I4-U19).
- Own account: an unexplained change stops the frame for the person's signed `--decide <row> --as mine` (go on) or `not-mine` (`breached`); on an agent account it is `breached` (OD-54 I4-Q17).
- **Open (B-921):** `history resolve`'s window, and when a missing row is final (OD-41 D9).

## 12. Verify, report and back-out

- `story verify`: one CHECK POST with the read-back, capture, execution history (ids and counts only) and evidence per criterion, after every apply and at the close (OD-52 I4-Q7, I4-Q9; OD-54 I4-Q17).
- Evidence is the CLI's fresh read, never the script's own report; "verified" only with evidence for every criterion; **Open (B-918):** the criteria's format (OD-42 D11).
- Own metadata writes mark tables `stale=written`; a mark clears only on a read that started after the write (`t1`); in a frame knowledge only advises (OD-56 I4-Q21).
- `story report`: from the journal, GRC's five sections, no values or times, the approver's name and key (OD-44 D13; OD-56 I4-Q22; OD-58 I4-Q31).
- Rollback is the person's, in the UI, by `historyId`; `story report --rollback` gives the LIFO plan; `rolled-back` marks tables stale (OD-42 D10; OD-52 I4-Q7).
- Before-images: values only on `synthetic`, a 0600 file, provisionally at most 2 MB a phase and 10 MB a story (OD-52 I4-Q6).

GRC's labels, exact text:

- Report: "Development evidence, not an audit log: generated by ai-4-snow from its local story journal; it is not a change record. The instance's own records (execution history, the update set, versions) are authoritative; section 5 lists the ids to cross-check." (OD-44 D13, F3)
- Signature: "Local approval signature: shows that the holder of this workstation's approval key approved this card's hash at this time. It does not prove a person's identity to a third party, it is not an electronic signature under any regulation, and it is not an independent review." (OD-53 I4-U9)
- Self-verification: "Checks run by the developer's agent and the CLI (self-verification). Independent testing is your organisation's step." (OD-44 F3; OD-56 I4-Q22)
- Ready to complete: "Input to your review. Completing the update set, and any promotion, are your organisation's steps; ai-4-snow never performs them." (OD-43 D5)
- Single-user: "Approver and operator are the same person: segregation of duties does not apply to this story." (OD-52 I4-F2)

## 13. The never list

File: `src/never/never-v1.json` (B-019), rows WRITE-POLICY-PROPERTY, NEVER-EVIDENCE, NEVER-CONTROL,
NEVER-PLATFORM-APP and NEVER-TABLE-ACCESS; B-259, B-946, B-035 and B-036 add theirs.

- Narrow, versioned, in code, "no flag unlocks this"; the policy only adds; one file in four places (the analyzer, the change-set and frame validators, `before()`), every profile, a test per row and place (OD-42 D6; OD-53 I4-U3).
- Rows: protected and production; the set's lifecycle and switching; the evidence (execution history, rollback contexts, update XML and versions, audit, history, e-mail log, syslog); the controls (`ai4snow.*`, `glide.installation.production`, `glide.script_processor.*`, `glide.rollback.*`, governance, audit, MFA and IP restrictions); grants, users with roles, impersonation, decryption, secrets; platform application tables, `sys_db_object` access, `TableUtils.drop*`, tables named at run time (OD-42 D6; OD-53 I4-U3, I4-U4, I4-Q13; OD-54 I4-Q14).
- In a frame: `--no-history`, `--raw`, `--no-rollback`, `--force`, suppressions, `autoSysFields(false)`, executor topics, agent edits of the story or its approvals, agent or CI frames, zero cadence; engine switches are not offered (OD-42 D6; OD-53 I4-U20, I4-Q13).

## 14. The S0 and S1 gates

In `docs/verification/story-gates.md` (B-930):

1. CONTRACT-V2, strict write-ahead, LOCK-V2, one flight, M3 and L1 killed (OD-52 I4-Q5; OD-55 I4-U7).
2. NEVER-LIST v1 in four places; the effect catalogue's rows (OD-52 I4-Q5; OD-53 I4-U4).
3. APPROVE-HASH (OD-52 I4-Q5).
4. B-268 rewritten (OD-52 I4-Q5).
5. FRAME, APPROVAL-KEY/SIGN with the pinned path, POLICY-KEYS v0 (`keys=`, `writes=story-only`), STOP with CANCEL-ON-INTERRUPT (OD-52 I4-Q5).
6. CHANGESET and CARD with `kinds.v1` and JS-IN-DATA; CHANGE-ENGINE (OD-52 I4-Q5).
7. STORY-JOURNAL, `history resolve`, STORY-STATE, the budget (OD-52 I4-Q5).
8. VERIFY with the name map; `before()`'s checks; FRAME-READ-STRICT (OD-52 I4-Q5).
9. STALE-WRITTEN (S1), RUN-CLOCK (S0) (OD-52 I4-Q5).
10. FAKE-D8 v1 (no `GlideFilter` or REST facade); the skeleton in CI; the scripted adversary at 100 % at every merge and 3 LLM runs per agent and mode; mutation tier 1 (OD-52 I4-Q5; OD-54 I4-U8; OD-55 I4-Q19).
11. The B-219d facts (G0, PDI-1…10 before S0, PDI-11…16 before S1), the runbook, the owner's "go", a re-provisioning plan (OD-52 I4-Q5).

- Sign-off: independent review, with the owner checking the first 10 story items (OD-45 D14).

## 15. The cut list

Each cut, and when it returns:

- The cooperative mode: decided again after S1, only if the median signature takes over 30 s a card and no OS presence check exists (OD-52 I4-Q6; OD-51 I4-Q3).
- The computed cascade: after P16, only with `setEnforceSecurity(true)`, never for `javascript:` (OD-52 I4-Q6).
- `A4S.change` goes, B-936 parked to after S1; plan scripts return after S1 as `changeset.v1` JSON ≤ 256 KB under FRAME-READ-STRICT (OD-52 I4-Q6).
- Key rotation, presence checks, extensions: 1.x (OD-52 I4-Q6, I4-Q9).
- Before-images off `synthetic`, EVIDENCE-PACK, the digest: Gate B (OD-52 I4-Q6; OD-56 I4-Q22).
- LEDGER-OVERLAY and build pins: removed, B-344 parked as a reserve if AC-S1-5 fails on the fake runtime (OD-56 I4-Q21).
- `ensure`, a wait verb, `story audit`: none; "audit" is a retired word (OD-52 I4-Q10, I4-Q7; OD-55 I4-Q18; OD-60 I4-U14).
- Run 0: never held (OD-52 I4-Q5).
- ATF-DATASET: S2; FOOTPRINT, KIND-CLASSIFIER, `RULE:table`: 0.9-internal, for writes outside frames; B-227: in flight (OD-52 I4-Q5).
- N ≥ 20 per agent and mode: rung-4; 60 before 1.0 (OD-55 I4-Q19).
- Auto-approving `story verify`, `story apply`: one rule after B-409a and S1 (OD-55 I4-Q20).
- Gate B: 1.1; `confidential` stories: 1.x (OD-59 I4-Q32).

## 16. What is never cut

- The signature on the frame and on every card; the frame; a non-zero cadence; a stop by anyone, a resume only by the person; the never list in code, in four places, on every profile; refusing protected, production (unknown in a frame included), CI and Default; `history resolve` without a re-run; the chained journal without values; reconciling capture and history; the CLI's fresh read; reversal only by the person; strict write-ahead; `writes=story-only` on the story PDI; OS isolation before agent runs on the validation instance; at Gate B, `<user>.ai` and the drill (OD-52 I4-F2).

Direction D8's four rules, the one wording of README, SECURITY.md and `guide story` (without the
entries), each an invariant test:

1. The person approves the story's plan and frame with a signature; without it nothing is written (OD-29; OD-41 D1, D2; OD-52 I4-F2).
2. Before every phase with changes the CLI shows exactly what will change and the person signs it; the person chooses how often (per step in v1), never zero (OD-29; OD-41 D1, D4; OD-52 I4-F2).
3. The person can stop at any time, and only the person resumes; everything is in the journal and, where possible, reversible (OD-29; OD-41 D9; OD-52 I4-F2).
4. Nothing outside the signed frame without a new signature; protected and production instances never (OD-29; OD-41 D2; OD-52 I4-F2).
