# Open questions

Every open question goes into this file on the day it arises: one for the owner, one for a
decision epoch, or one that changes a spec. None lives only in a conversation (the owner's
rule, 2026-12-14).
- **IDs.** A question gets an ID `Q-nnn` and an owner action an ID `A-nnn`. An ID is never
  reused.
- **Settling.** A settled question moves to [Settled](#settled) with the entry or item that
  settles it. Decisions themselves live in [DECISIONS.md](DECISIONS.md).
- **What stays elsewhere.** An item's own design questions stay in its spec, as **Open points**
  in [BACKLOG.md](BACKLOG.md).

## Waiting for a decision

| ID | Question | Source | Options | Who decides | Needed by | Status |
|---|---|---|---|---|---|---|
| Q-001 | Once OD-71 lapses at the 0.9-internal cut, does macOS return to the branch gates? Do the 45-minute limits stay? A hosted macOS job that no runner acquires fails after about 15 minutes, so returning the leg brings back the blocked platform gates. | OD-71 (E11); CHORE-003's review | (a) restore it, as OD-71 says; (b) keep macOS off the branch gates while the nightly, every full tier and the release SHA keep it, until runner capacity changes; (c) a paid plan or larger runners | the owner, or a decision epoch | the 0.9-internal cut | open |
| Q-002 | Does OD-31's "Enabled after B-219" mean "switched on from B-140's PDI facts", as E1-SF-4 reads it? | OD-31 (C13); OD-61 (E1-SF-4) | that reading, or another | a decision epoch | 0.9-preview | open |
| Q-003 | Do OD-45's 60 pooled attempts count per mode? Per mode doubles the runs. | B-414's first open point; OD-45 (Q15); OD-55 (I4-Q19); OD-66 | per mode; pooled across the modes | the owner, with the eval cap | rung-4 | open |
| Q-004 | May a read run without the in-flight lock when the data folder is read-only, as in an agent's sandbox? | B-023 (SINGLE-FLIGHT) | keep the refusal, which names `AI4SNOW_DATA` (today); a read without the lock, while every write is still refused | a decision epoch, with evidence from a real sandbox | after the 0.9-internal cut | open |
| Q-005 | Should OD-68's "a doubt joins" (E8-Q7) be revisited, if review findings keep the cut from Wednesday 2026-12-16? | OD-68 (E8-Q7) | keep it; send doubts to the known issues, except the never list, the protected refusal and any leak | a decision epoch | Tuesday 2026-12-15, only if the trend needs it | watch |
| Q-006 | OD-34's 1 % bar for the exemption. OD-66 wrote advice into the item's open points, not a decision. | B-264; OD-66 | per B-264's open points | a decision epoch | B-264's milestone | open |
| Q-007 | The page cache's cap for every writer: 64 MB per instance's store, as OD-66 advises. | B-349, B-442; OD-66 | per the items' open points | a decision epoch | B-442's milestone | open |
| Q-008 | The write card outside a frame in 1.0, as a form of `story approve`. | B-937; OD-66 | per B-937's open points | a decision epoch | 1.0 | open |
| Q-009 | Which milestone holds the five items that OD-70 returned to todo and that wait for story-v1 work: B-344, B-331, B-954, B-927 and B-926? Their open dependencies include 48 story-v1 items, five 0.9-preview items and B-138 (`blocked-owner`). While they stay in 0.9-internal, B-513 cannot be claimed, so there is no cut on Wednesday. | OD-70 (E10-Q2) | (a) move them out of 0.9-internal, to the milestone of their dependencies; the cut can stay on Wednesday; (b) keep them in 0.9-internal; the cut waits for that work | the owner | Tuesday 2026-12-15, for a cut on Wednesday | open |
| Q-010 | Are OD-52's merges undone? OD-52 merged B-331 and B-954 into B-918 and made B-927 a section of B-955; all three targets are story-v1 and todo. | OD-70 (E10-Q3) | undo them, so the items are separate work again; keep them, so the work is done in B-918 and B-955 | the owner | before B-918, B-955 or one of the items is claimed | open |
| Q-011 | Are OD-52, OD-56 and OD-63 amended for these items beyond their status? | OD-70 (E10-Q4) | amend them; leave them, so only the status changed | the owner | with Q-010 | open |
| Q-013 | Is a macOS leg that no runner acquired (GitHub's "not acquired", at about 15 minutes) re-run, rather than counted as OD-71's "macOS failure on `main`", a P1 FIX? OD-71's corrected Decision says so; that bullet came with the correction, and the review of the correction asked the owner to confirm it. | OD-71 (E11); CHORE-003's review | (a) re-run, not a P1 FIX, as the entry says; (b) every macOS failure on `main` is a P1 FIX, a leg that never started included | the owner | the 0.9-internal cut (its full tier and nightly) | open |

## Owner actions that unblock work

Each of these needs a fact or an act that only the owner can give.

| ID | Action | Source | Unblocks | Needed by | Status |
|---|---|---|---|---|---|
| A-001 | The employer's written confirmation (OD-02). | OD-02; OD-63 (E3-Q2); OD-65 (E5-Q1) | any release, npm name, tester or announcement | before anything is published | open |
| A-002 | Name the PDI, with its host and credentials kept outside the repository. | OD-65 (E5-Q3); OD-06 | the live items: B-138, B-140, B-145, B-221, B-223, B-428 and the rest of the PDI work | story-v1 | open |
| A-003 | Record the npm name check and the headline. | OD-03; OD-60 | rung-5 | rung-5 | open |
| A-004 | Provide an agent-host account. | FIX-086 | FIX-086 | 0.9-preview | open |
| A-005 | Start the optional Craft Sharing Protocol feature. | B-806; OD-66 | B-806 | 1.x | open |
| A-006 | Change the passwords after the cleanup by hand. | B-125's outcome; B-157 | B-157 | 0.9-preview | open |
| A-007 | Run the Windows acceptance run on the owner's machine. | B-115 | B-115 | 1.0 | open |

Every item with status `blocked-owner` waits for one of these actions; the
[ROADMAP table](ROADMAP.md#work-items-claimable) lists them.

## Settled

| ID | Question | Settled by | Date |
|---|---|---|---|
| Q-012 | Is the macOS decision's Reason corrected? It said the test job's 15-minute limit counted the wait for a runner. GitHub's records show that a hosted job no runner acquires fails at about 15 minutes, whatever its limit. | OD-71: its Reason was corrected before the entry landed, so no amendment was needed; the Decision is unchanged (CHORE-003) | 2026-12-14 |
