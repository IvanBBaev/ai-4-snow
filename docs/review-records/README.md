# Review records

OD-26 (Q31): an item that changes a safety or contract path (analyzer, wrapper, parser, output,
cancel, transport, masking, data class, isolation, formats, and since iteration 2 also agent
install, recipes, script input and doctor) merges only after an independent review by another
session or model. Each such item leaves one file here, `<ID>.md`, in the item's own branch:

- **Item** and the **paths** it changes;
- **Reviewer**: who reviewed it, independent of the session that implemented it;
- **Verdict**: `approve`, and the round it was given in;
- a table of the **rounds**: what each round found and how it was resolved.

The reviewed change is the item's commit; later commits on the branch may only rebase it onto
`main` and mark the item done.

`RETRO-<sha>.md` records the retroactive review of a commit that reached `main` without one
(OD-38 C16): the commit, its reviewed patch-id, the findings, and for each finding whether it is
still live on `main` and which item or `FIX-nnn` handles it.
