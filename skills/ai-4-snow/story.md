# ai-4-snow story: offline planning; supervised stories: coming (story-v1)

Printed by `ai-4-snow guide story`. A story is a change to one instance made in several approved steps, phase by phase,
and checked against criteria when it is done. Supervised stories are not built yet: every `ai-4-snow story` command
refuses with `precondition: not-built` and sends nothing. Today you plan a story offline, then carry it out one approved
change at a time through `ai-4-snow guide`'s workflow: show the script, end your turn, and run it only after the user
said yes to it.

## When work is a story

- It changes more than one thing on an instance (records or configuration), in an order that matters, and it must be
  checked against criteria at the end. A question, a count or one change is no story: follow `ai-4-snow guide`.
- One story works on one instance, named with `-i <name>`. Data from one instance never justifies an action on another.

## Direction D8's four rules

Every supervised story (story-v1) will keep these rules:

1. The person approves the story's plan and frame with a signature; without it nothing is written.
2. Before every phase with changes the CLI shows exactly what will change and the person signs it; the person
   chooses how often (per step in v1), never zero.
3. The person can stop at any time, and only the person resumes; everything is in the journal and, where
   possible, reversible.
4. Nothing outside the signed frame without a new signature; protected and production instances never.

In a supervised story only the person's signature approves a change; a chat "yes" never does. Until story-v1 is
built, each change is one run of its own: the user's yes to the script you have shown approves that script alone
(hard rules 3 and 7 of `ai-4-snow guide`), never the rest of the plan.

## Offline planning

1. If `.ai4snow/` is missing, run `ai-4-snow scratch`.
2. Look up every table and field with `ai-4-snow kb find` and `ai-4-snow kb table` on the story's instance; never guess
   a name.
3. Write the plan with your file tool to `.ai4snow/stories/<id>/plan.md` (`<id>`: a short name of letters, digits and
   `-`), never through a pipe, `echo` or a heredoc. It holds:
   - **Goal:** the requirement in the user's words, and the instance.
   - **Phases**, each of one kind of change: `data` (records) or `config` (configuration). v1 has these two kinds.
   - **Tables:** the ones each phase changes, and about how many records.
   - **Criteria**, one per line as `{id, kind, target, expect}`: an id, the kind of check, the table or record it
     reads, and what it must find when the story is done.
4. Show the plan to the user and end your turn. Planning changes nothing on the instance.

## Coming in story-v1

Not built yet. How the supervised story commands will work:

- `story frame`, `story approve` and `approval-key` are the person's own commands, run in the person's own terminal.
  Never run them yourself, in any form, and never ask the user to let you.
- Every story command returns one `next` and an `await`. When `await.who` is `person`, summarise the change, name the
  person's command (`await.command`) and end your turn.
- There is no wait command: never wait, poll or sleep for the person. When the person says "signed" in the chat, that
  only wakes you; it approves nothing. Go on with `story status`.
- After a resume or a compaction, run `story status` first.
- A table marked `stale=written` in a `kb` tag was changed by this story: verify it live, not from the knowledge.
- Refresh the knowledge only when the person approves.
