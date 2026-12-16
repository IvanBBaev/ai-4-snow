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
| Q-015 | Does OD-52's condition for the computed cascade still bind B-926? OD-52 (I4-Q6) cut it from Story v1: evaluation returns after P16, never for `javascript:` conditions and only with `setEnforceSecurity(true)`. OD-70 and OD-72 made B-926 `todo` in story-v1. No open item observes P16 since B-219 was parked (OD-63 E3-Q1), and B-926 depends on B-628, which is in 0.9-preview, a later milestone. | OD-52 (I4-Q6); OD-70 (E10-Q4); OD-72 (E12-Q1); OD-73 | (a) the condition binds: a PDI item takes P16, B-926 waits for it and follows B-628 to 0.9-preview; (b) OD-52 is amended: B-926 is built in story-v1 with `verified: false` until P16, as its spec says, and B-628 moves to story-v1 or leaves B-926's dependencies | the owner | before B-926 is claimed | open |
| Q-017 | Does the instance's script engine drop a Unicode format character (`Cf`) in code, so that the code it runs reads otherwise than it shows? The answer is recorded at class level only (OD-64). | FIX-067's `hidden-set-rest` draft; FIX-103 | It decides only whether FIX-103's fail-closed set may later be relaxed: (a) the engine drops such a character: the set stays as FIX-103 makes it; (b) it does not: a later item may relax the set, by a recorded decision. Until it is answered, FIX-103's set holds | an observation on the PDI the owner names (A-002) | after the cut | open |
| Q-018 | Does the loss stand? Scrub version 3 (FIX-057) rewrites an oversized journal line to today's view and drops its `flags` (each file's `hmac` included) and a blocked line's `analysis`. The loss is permanent: FIX-059 (0.9-preview, P3) cannot restore them, and the first `history` command rewrites every line. | FIX-057's open point | (a) the loss stands, and FIX-059 widens the view only for lines not yet rewritten; (b) FIX-059's wider view becomes version 3's view now, in the cut (DATA, P1). (b) is recommended: the journal is the owner's record, and a run's flags are its core. Until it is answered: (a), with FIX-059 unchanged | the owner, as (b) goes beyond OD-68 E8-Q7's classes | the cut: the owner's first `history` command on the cut build rewrites real lines | open |
| Q-020 | Which bounds count as PERF-HUGE-TABLE's time window? Any comparison of `sys_created_on` with a value counts today, whichever rows it keeps: a one-sided bound that keeps the older rows (the cleanup case), and bounds joined by `^OR` that together keep every row. | FIX-006's review, round 10, and its Outcome (Limits); FIX-128 | (a) both count, as today, and stay documented limits; (b) neither counts: such a query blocks until it has a lower bound or `--allow-heavy`; (c) only the second stops counting. Until it is answered: (a) | the owner | before FIX-128 is claimed | open |
| Q-021 | May a fingerprint of local text (the script, the input, a file) be keyed for an instance that may not be the one the run reached? A `started` or `blocked` line is keyed by the profile's host before the run reports its `instance_id`, so a clone behind the same host gets the original's key; and the history sweep keys an old line under the key bound to its host now, also when the line is older than that binding. Both relax B-025's rule that no fingerprint links two instances. | B-239's Outcome and its Owner question | (a) accept it for local text, as built; (b) a stale check marks the `started` line's fingerprints `unknown`, and the sweep keeps no fingerprint for a line older than its host's binding. Until it is answered: (a) | the owner | before B-955 or B-941 compares fingerprints | open |
| Q-022 | How does the analyzer meet SAN-25's cold-start budget (a 1,000-line script judged cold in under 250 ms) on CI's slowest shared runners? FIX-138's two passes cut its work by about a third with the same verdicts, but on the slowest runners the 1,000-line script still takes 1 to 4 % more than the budget, so CI's line of the cut list can't be shown green on every leg. | FIX-138's Outcome, its draft `analyzer-load` | (a) the analyzer is bundled into one module at build: a build tool, and a load of 24 ms instead of 42; (b) V8's compiled code is kept between runs; (c) the CI legs scale the budget by the runner's own speed, measured on the same runner, while SAN-25's 250 ms is measured on a reference machine and recorded in FIX-138's Outcome; (d) the cut waits for (a) or (b). (c) is recommended for the cut, with (a) or (b) as a later decision. Until it is answered: (d) | the owner | the cut | open |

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
| A-008 | Set the record's eval cap after the first B-409a. Until then OWN-10's figure is an interim ceiling. OD-55's advice: about $250 per release candidate at R1-class models, about $300 once for an Opus-class final candidate. | OD-61 (E1-SF-2); OD-55 (I4-Q19); B-414's second open point; OD-73 (E13-Q3) | the spend of the eval runs: B-427, B-432 and B-438 (B-438 also needs the agents' accounts) | after the first B-409a | open |

An item with status `blocked-owner` waits for one of these actions, or for an input that only
its own spec names, under "Needs owner / live instance". On 2026-12-14 the second group is B-299,
B-322, B-348, B-515, B-516, B-519, B-525, B-528, B-962 and B-985. The
[ROADMAP table](ROADMAP.md#work-items-claimable) lists every blocked item.

## Settled

| ID | Question | Settled by | Date |
|---|---|---|---|
| Q-001 | Once OD-71 lapses at the 0.9-internal cut, does macOS return to the branch gates? Do the 45-minute limits stay? | OD-73 (E13-Q1): OD-71 does not lapse at the cut; macOS stays off the branch gates and keeps the nightly, every full tier and the release SHA; it returns by a new entry after 20 nightly runs in a row whose macOS legs each got a runner within 5 minutes; the limits return to 15 minutes at the cut | 2026-12-14 |
| Q-002 | Does OD-31's "Enabled after B-219" mean "switched on from B-140's PDI facts"? | OD-73 (E13-Q2): yes, by OD-28 (Q7) and OD-63 (E3-Q1); a row from the validation instance switches nothing | 2026-12-14 |
| Q-003 | Do OD-45's 60 pooled attempts count per mode? | OD-73 (E13-Q3): pooled across both modes per gating agent, with at least 20 in each; rung-4's 20 stay per mode; the eval cap is A-008 | 2026-12-14 |
| Q-004 | May a read run without the in-flight lock when the data folder is read-only, as in an agent's sandbox? | OD-73 (E13-Q4): no, the refusal stays and B-023 lands as specified; the question returns only with an observation from a real sandbox | 2026-12-14 |
| Q-005 | Should OD-68's "a doubt joins" (E8-Q7) be revisited, if review findings keep the cut from Wednesday 2026-12-16? | OD-73 (E13-Q5): no; if the cut does not hold, the date moves | 2026-12-14 |
| Q-006 | OD-34's 1 % bar for B-264's exemption. | OD-73 (E13-Q6): the bar holds for the rule's blocks, per mode; the exemption is a warning and needs no rate | 2026-12-14 |
| Q-007 | The page cache's cap for every writer. | OD-73 (E13-Q7): one cap for every writer, `pages build --all` included; 64 MB a build until B-338 lands, 64 MB per instance's page store from then on; provisional | 2026-12-14 |
| Q-008 | The write card outside a frame in 1.0, as a form of `story approve`. | OD-73 (E13-Q8): 1.0, under `story approve`; the form's design is B-937's open points, answered before the item is claimed | 2026-12-14 |
| Q-009 | Which milestone holds the five items OD-70 returned to todo: B-344, B-331, B-954, B-927 and B-926? | OD-72 (E12-Q1): they move to story-v1; B-142 stays in 0.9-internal | 2026-12-14 |
| Q-010 | Are OD-52's merges into B-918 and B-955 undone? | OD-72 (E12-Q2): undone; B-918 depends on B-331 and B-954, B-955 on B-927, and `story audit` and `story rollback` are verbs again | 2026-12-14 |
| Q-011 | Are OD-56 (B-344) and OD-63 (B-142) amended beyond these items' status? | OD-73 (E13-Q9): neither; B-142 is built offline and reopens no validation window; B-344 stays `todo` as OD-56's reserve and starts from AC-S1-5's result | 2026-12-14 |
| Q-012 | Is the macOS decision's Reason corrected? It said the test job's 15-minute limit counted the wait for a runner. GitHub's records show that a hosted job no runner acquires fails at about 15 minutes, whatever its limit. | OD-71: its Reason was corrected before the entry landed, so no amendment was needed; the Decision is unchanged (CHORE-003) | 2026-12-14 |
| Q-013 | Is a macOS leg that no runner acquired re-run, rather than counted as a P1 FIX? | OD-73 (E13-Q10): re-run, no P1 FIX; a leg that started and failed is a failure, and a leg that was not acquired never counts as passed | 2026-12-14 |
| Q-014 | Is B-954's verb renamed, or does claims row C-24f change? | OD-73 (E13-Q11): the verb is `story reconcile`; C-24f stays, and `audit` stays a removed verb | 2026-12-14 |
| Q-016 | How are the older analyzer gaps found by the FIX-070/FIX-088 train's security review handled: a write method called through `.call`, `.apply`, `.bind` or `Reflect.apply`; a read method used as a tag on a secret field or property; a table helper used as a tag? | The owner, 2026-12-15: the two medium ones, the detached write and the tagged secret read, are fixed now, as FIX-106 and FIX-107; the tagged table helper is filed as FIX-108. All three are in the ANALYZER lane and in the cut | 2026-12-15 |
| Q-019 | Does story-v1 work land during the 0.9-internal cut sprint? | OD-74 (E14-Q2): yes, as is; the total is 16 so that it doesn't take the cut's 14 (`docs/backlog/lanes.json`) | 2026-12-15 |
| A-009 | Record his check of B-902 (STORY-SPINE), as OWN-07 and Variant B's first rule ask. | OD-74 (E14-Q1): the owner checked B-902 and approves it; the module bodies of B-906, B-907, B-908, B-909, B-912, B-913, B-922, B-955 and B-966 may land, each after its own review | 2026-12-15 |
| Q-023 | Do the claim limits rise for the cut's last day, when every open item is assigned and the limits blocked ready work? | The owner, 2026-12-16: yes; `docs/backlog/lanes.json` total 24, ANALYZER 18 | 2026-12-16 |
