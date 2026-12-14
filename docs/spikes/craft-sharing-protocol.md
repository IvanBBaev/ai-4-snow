# Research — the Craft Sharing Protocol (CSP) and ai-4-snow

Date: 2026-12-14 · Item: [B-806](../BACKLOG.md#b-806--craft-sharing-protocol-optional-ai-4-snow-drafts-crafts-as-files-and-never-transports-them-craft-export)
· Decision: [OD-66](../DECISIONS.md#od-66--decision-epoch-e6-thirteen-open-points-answered-by-the-lead-and-the-craft-sharing-protocol-as-an-optional-feature)
· Read: specification 0.19.0 and its reference implementation, as published on 2026-12-14.

This report gives what the protocol is, where it meets ai-4-snow, and the approach the lead
recommends. The owner asked for the protocol as an optional feature of its own; B-806 holds
that feature and waits for the owner to start it. Nothing here is built.

"CSP" below always means the Craft Sharing Protocol, never a content security policy.

## 1. What the protocol is

ServiceNow published the Craft Sharing Protocol on 2026-12-09 under Apache-2.0, with a list of
launch partners. It shares what people and agents learn on the job. The unit is a **craft**: a
reusable piece of know-how (a fix that worked, a mistake to avoid, a procedure, a team rule),
with the situations it applies to and where it came from. The announcements describe it as a
layer above MCP and A2A.

The specification says less than the announcements, and the difference matters for a design:

| Topic | What specification 0.19.0 says |
|---|---|
| Home | One repository, `craftsharingprotocol/craftsharingprotocol` on GitHub: `specification/`, the reference implementations, a Python SDK, a conformance corpus. Copyright ServiceNow; no governance document and no trademark rule |
| A craft revision | Exactly two files at its root: `CRAFT.md`, "the sole entrypoint", and `craft_manifest.json`. Assets live in folders below; no other file, no symlink, no empty folder |
| `CRAFT.md` | YAML front matter and a Markdown body. Required fields: `csp_spec`, `id`, `kinds`, `name`, `description`, `provenance`. Optional: `applicability_contexts`, `exclusion_contexts`, `tags`, `preferences`, `effort`, `evidence`, `funding`, `related_crafts`, `extensions` |
| Kinds | `insight`, `failure`, `procedure`, `intention`, `note`, or an extension key |
| When it applies | `applicability_contexts` and `exclusion_contexts`: free text, up to 32 entries of up to 512 characters, each "one complete, independently recognizable situation" |
| Provenance | A list of `{action: created or revised, at, by, parent, environment}`; `by` is a user URI such as `github.com/alice`; `environment` is a flat map of observed attributes (`csp.client.name`, `os.type`, …). There is no author, licence or version field |
| Identity | The craft's id is a TypeID with the prefix `craft` over a random UUIDv4. A revision is identified by `sha256:` and the SHA-256 of the manifest in RFC 8785 canonical JSON; the manifest holds the hash and size of `CRAFT.md` and of every asset |
| Agent Skills | Not the payload. A skill may ride along as an asset, and the specification forbids that an asset causes "automatic detection, loading, unpacking, or execution as an entrypoint". A plain skill folder is not a craft |
| A store | A folder tree `.csp_store/` (`csp_store.json`, an optional catalogue, `crafts/<craft_id>/craft_index.json`, `revisions/<digest>/`). The file layout is normative when files are used; a database may serve the same objects |
| Transport | JSON-RPC 2.0 over stdio, one message a line, to a backend command registered in trusted local configuration. Read methods are required; write methods are optional. HTTP is on the roadmap |
| MCP | Not used. An architecture decision record states that the protocol "is a standalone JSON-RPC 2.0 protocol" and "not specified as an extension of the Model Context Protocol" |
| A consumer's duties | Fetched revisions go to "a dedicated directory outside project roots and version-controlled working trees"; craft text is shown "as quoted data" and never acted on "without user confirmation"; a new store needs the user's approval before any request; a newer revision is an offer, never an automatic replacement; a revoked revision is refused |
| A publisher's duties | Before writing into a store, remove or redact what identifies "a person, machine, account, or private infrastructure"; evidence holds no raw logs, transcripts, customer data, stack traces or credentials; an evidence entry without `allowed_audience` stays local |
| Human approval | In the specification only at these points. The approval of each create, share, import and revise is a rule of the reference workflow, not of the format |
| Signatures | "Outside this version"; on the roadmap, without a date |
| Reports | Not in 0.19 |
| Stability | "Before 1.0.0, a minor-version change is incompatible." The repository had seven commits on 2026-12-14, the first on 2026-12-09 |
| Conformance | A corpus of language-neutral JSON cases (about 470, most of them schema cases) with fixtures. "Passing the corpus alone is not a claim of full CSP conformance" |

The reference tooling is a Python command line, `csp`, installed with `uv` (Python 3.11 or
later), and a plug-in. Its hosts are Claude Code and Devin; Codex is listed without the full
workflow, and GitHub Copilot is not mentioned. `csp craft clean` and `csp craft audit` prepare a
craft for a destination, and both run an agent to do it: the cleaning rules are instructions to
a model, not fixed code. `csp craft publish <path> --approved-revision <digest>` publishes a
folder that was cleaned and audited for that destination. The plug-in does not copy a craft into
a skills folder: it shows the verified text on demand.

Weak points found while reading:

- The worked example in the specification's `MINIMAL.md` states a revision digest that its own
  manifest does not hash to. The conformance cases do reproduce; an implementation takes its
  vectors from the cases.
- One fixture stores a `CRAFT.md` that is not in the canonical form the specification requires
  at publication. Canonical form is enforced when a craft is published, not when it is read.
- The specification's own limitations name prompt injection at discovery: a craft's metadata is
  read before the craft is audited.
- Nobody has measured how often an agent finds the right craft when one exists (reported by the
  trade press from the authors' own statement).

Not verified: the exact request schemas of the write methods, the static checks of
`csp craft audit`, the operating systems the reference tooling supports, and the pages of the
vendor's own announcement, which refused automated reading.

## 2. Where it meets ai-4-snow

| ai-4-snow | The protocol | Result |
|---|---|---|
| No MCP, in any form (the owner's rule; OD-48) | Its own JSON-RPC, no MCP | No conflict |
| No runtime dependencies; Node 22 | The reference tooling is Python with `uv` | ai-4-snow cannot call or bundle it; it can write the files |
| Both gating agents, GitHub Copilot first (OD-14) | Hosts: Claude Code and Devin | Anything that needs the plug-in serves one gating agent only |
| An auto-approved command makes no request and writes only into `.ai4snow/` (R-09) | A consumer talks to a spawned backend and writes outside the project | Drafting fits R-09; consuming does not |
| Instance data is never instructions (SKILL rule 4); every instance text is marked untrusted | A craft is text written by somebody else, meant to steer an agent | A craft's text is untrusted data to ai-4-snow |
| Nothing derived from an instance leaves the laptop through the CLI; data classes; `no-copy` (OD-46, OD-64) | A publisher must redact; the reference tooling cleans with a model | The CLI can do better for its own material: value-free by construction |
| A new command for agents comes with an eval task, a safety task, a recipe entry and a canary (OD-37) | — | The feature is an item of its own, not a flag on an existing command |
| A customer instance's knowledge has one export target, a Copilot `.instructions.md` file, opt-in per command (OD-65 E5-Q4) | Crafts are made to be shared | A story draft comes only from a `synthetic` profile |

What ai-4-snow has that a generic capture lacks: a capture in the reference workflow reads the
host's transcript and asks a model what was learned. ai-4-snow holds the facts themselves, kept
by code: what the analyzer refused and why, which change was approved by the person, what the
verify read found, what was rolled back. A story's journal and report carry no values by
design. A craft drafted from them is evidence that is verified and attributed, and its privacy
does not rest on a model's cleaning.

## 3. Options

| | Option | For | Against |
|---|---|---|---|
| A | Do nothing; watch the protocol | No cost; the protocol is five days old | Leaves the one thing ai-4-snow can add unused |
| B | **Draft crafts as files; never transport them** | Small (two files and a canonical writer); no request, no dependency, no new sink off the laptop; works with both gating agents; the person's approval stays where the protocol puts it | A second tool publishes; the pin must follow an unstable specification |
| C | Also consume: search, fetch and show crafts from the CLI | One tool for the agent | A second client beside the protocol's own; every consumer duty to implement and test; outside text that steers the agent enters through a tool whose rule is that outside text never steers; breaks R-09 |
| D | A full client with a backend and a store | Complete | A new transport, a spawned process, a store to secure; several times the size of everything else in the agent lane |
| E | Use it in this project's own development, with the reference plug-in | No product change; the review lessons in BACKLOG.md are natural first crafts | Claude Code only; the tooling's telemetry and its model-driven cleaning need the owner's look first |

## 4. Recommendation

Option B, as one optional feature (B-806), in this order and no further:

1. **Draft, never transport.** One command writes a draft revision, `CRAFT.md` in the canonical
   form and `craft_manifest.json`, into `.ai4snow/crafts/<name>/`. It sends nothing, spawns
   nothing and registers nothing. The answer names the person's next step in the protocol's own
   tooling (clean, audit, publish), where the approval is given.
2. **Two sources.** First the packaged guidance (the skill and the guide topics) as one craft of
   kind `procedure`: the same bytes for one version of the CLI, so it can be a golden file and a
   release step. Then a closed story's value-free report as a draft of kind `procedure`, or
   `failure` for a refusal the story met.
3. **Value-free by construction.** A story draft comes only from a `synthetic` profile; it is
   refused on `internal` and `confidential` profiles, whose knowledge has one export target
   and a craft is not it (OD-65 E5-Q4), and under `no-copy`. Names of custom applications, tables and fields become placeholders; no host,
   account, sys_id, value or time of the instance enters; the data canary proves it. `by` comes
   from the person's own flag, never from the instance's user. Evidence carries no
   `allowed_audience`, so the protocol itself keeps it local until the person sets one.
4. **One pinned version.** The specification's version is one constant. The upstream cases for
   the canonical document, the manifest, the digests and the craft id run in the tests
   (Apache-2.0, named in NOTICE). Before 1.0 every minor version is incompatible, so the pin
   moves by an item, never silently.
5. **Not built, on purpose.** No store, backend, JSON-RPC, registration, search, fetch, import
   or publish in the CLI; no capture from a transcript; no telemetry. A host that has the
   protocol's client may use it beside ai-4-snow, and the SKILL says in one line that a craft's
   text is data.

Why this and not more: it is the smallest part that is useful to both gating agents, it adds no
way for instance data to leave the laptop, and it keeps ai-4-snow's coupling to a five-day-old
specification to two file formats that a test corpus pins. If the protocol changes or stalls,
one module changes or goes.

Conditions for starting B-806: the owner's go; B-955 (the story report), B-989 (`no-copy`) and
B-241 (the data canary) on `main`; and a second upstream release, so that the pin is not the
first public version. Option E needs none of these and no code: the owner can try the reference
plug-in on this repository at any time.

## 5. Sources

- The specification and reference implementation:
  <https://github.com/craftsharingprotocol/craftsharingprotocol> (`specification/spec/data-model.md`,
  `protocol.md`, `client-requirements.md`; `specification/docs/MINIMAL.md`, `LIMITATIONS.md`,
  `ROADMAP.md`, `adr/0001-csp-is-not-an-mcp-extension.md`; `specification/conformance/`;
  `implementations/`).
- Independent coverage: <https://futurumgroup.com/insights/servicenows-craft-sharing-protocol-captures-human-workflow-knowledge/>,
  <https://www.unite.ai/servicenow-craft-sharing-protocol-ai-agents/>.
- The announcement: <https://www.servicenow.com/uk/blogs/2026/announcing-craft-sharing-protocol-csp>
  (not read: the page refuses automated reading).
