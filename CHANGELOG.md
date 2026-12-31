# Changelog

All notable changes to ai-4-snow are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html): while on 0.x, a breaking change to
the CLI or its output contract bumps the minor version. The output contract carries its own
version (`"v": 1`). Backlog IDs refer to [docs/BACKLOG.md](docs/BACKLOG.md).

How a version is published: [docs/RELEASING.md](docs/RELEASING.md).

## [Unreleased]

### Security

- With knowledge of the table, a bulk write is refused where a filter the KB rules took as read may exclude no row
  (`KB-UNREAD-CONDITION` or `KB-REFERENCE-LITERAL`, which no flag lifts): an encoded query with a value joined to it that the
  analyzer does not know (`'state=' + A4S.params.state`), as the value may hold a condition of its own; rows chosen by a
  test on the rows of a query whose negated condition excludes nothing; `NSAMEAS`, and `NOTON` with a value that is no date;
  and a negated condition on a view or a remote table. A bulk write whose only conditions are negated text against a string, a URL or a
  duration needs the approval of a write without a filter (`WRITE-UNFILTERED-BULK`). Before, such writes ran with
  `--write`. A script that joins a value to an encoded query passes it as `addQuery(field, operator, value)` instead, as
  the finding says; reads and writes of one row keep their verdict (FIX-253).
- A write in the script of a `javascript:` value in a query takes the tier and the needs of the same write in the
  script itself: `--write` with a reason, an `--allow` for each rule and table that asks for one, and the warning that
  no rollback is recorded. `--allow EXEC-QUERY-SCRIPT` lifts only that the query runs a script; before, it sent such a
  write alone. The same holds for a call of tier X in it (a role granted, a job run, code from a string; not `EXEC-UNMODELED`), and
  for the script of a `javascript:` value inside it. A script that relied on that approval alone is now refused, and `next` names the
  flags it needs (FIX-266).
- In a script that does not parse, where the wrapper's helper may be any name, a record the helper makes through an
  alias (`api.table(…)`), a destructuring (`var { table } = A4S`) or a key in brackets (`A4S['table'](…)`) is read as
  one of its table: a write of it gets that table's rules (a role table's `WRITE-SECURITY-TABLE`) beside
  `WRITE-UNRESOLVED-TABLE`, a write on it that nothing loads is `CORR-UPDATE-UNLOADED`, and a `sys_created_on` window
  the scan ties to its queries keeps `PERF-HUGE-TABLE` away, as for `A4S.table(…)`. Before, such a write got only
  `WRITE-UNRESOLVED-TABLE`, and a windowed scan of a huge table through it was refused (FIX-224).
- In a script that does not parse, a method called by a key in brackets that string literals joined by `+` spell has the
  tier of its direct call: a scheduled job's run (`gs.executeNow`) so called, or taken by such a key, needs
  `--allow EXEC-ASYNC-JOB`. Before, `--write --force` alone sent it (FIX-275).
- A string literal with a line continuation (a backslash before a line break) is refused as `META-HIDDEN-CHAR`, in every
  script and on every profile, and no flag or comment lowers it: the instance's engine may keep the line break, so a
  filter, a window, a name or a value broken by one may read otherwise than it shows. Write the break as `\n`, or join
  the string's lines. Where the script does not parse, every backslash before a line break counts, in a comment or a
  template too. Before, only a script around a `javascript:` value was refused for one (FIX-262).
- A variable that may hold more than 16 records, as one choice of 17 calls that each make one, keeps their tables for the
  rules of reads: a full scan of a rotated or huge table through it is refused as the direct one is
  (`PERF-HUGE-TABLE`). Past 64 tables the analyzer keeps no more, and an unwindowed read through it counts as one of a
  huge table. With knowledge, a field name given to a method of the record (a condition, an order, a read, a set) that
  none of the kept tables has is `KB-UNKNOWN-FIELD` there too, a block with `--write`. Before, such a scan and such a
  field passed with no flag (FIX-242).
- In a script that parses, a use of `A4S` that may run what the object prototype holds with `A4S` as its
  `this` (a member the wrapper does not define, a join with text, any comparison, a conversion to a
  number) puts the helpers in doubt, as it did where the script does not parse (FIX-244).
- A bulk write (`updateMultiple()`, `deleteMultiple()`, a GlideRecord's and a GlideQuery's) runs its filter's query
  itself, so the rules of scans judge it as one: on a huge table such as `sysevent` or `ecc_queue` it needs a
  `sys_created_on` window with a lower bound or `--allow-heavy` (`PERF-HUGE-TABLE`), and on a large table an
  unselective one warns (`PERF-HOT-TABLE-SCAN`), whatever its limit. A clean-up bounded only from above
  (`sys_created_on < …`) is refused too, as its read is. Before, only a GlideRecord's `deleteMultiple()` on a large
  table warned (FIX-027).

### Changed

- The warning for a `--file` with hidden characters says that ordinary data carries some such characters and names three
  cases: right-to-left marks, a soft hyphen in hyphenated text and an emoji's variation selector. Before, it named only
  right-to-left text. The parameter's name, the code points, the count and the advice are as before (FIX-105).

### Fixed

- In a script that only reads, a negated condition that excludes no row stays a warning, which a comment and stale
  knowledge lower, beside a `.call`, `.apply` or `.bind` whose `this` is `null`, `undefined`, `arguments` or a literal
  (`fn.call(null, x)`, `o.m.bind(o)`), as long as the script does not hand its record on as a value. Such a call was
  counted as a write the analyzer cannot rule out, so `--write` refused the read (FIX-121).
- A tested load whose method is read in parentheses (`if ((gr.get)(id)) gr.update();`, `(gr?.get)(id)`) guards the write
  after it, as the plain call does. `CORR-UPDATE-UNLOADED` reported that write, uncertain (FIX-109).
- The search between GlideQuery variables that are written from each other no longer depends on the size of Node's stack;
  the analysis of such a script could fail with `ANALYZER-INTERNAL` (FIX-116).
- A script that does not parse and holds one very long name is refused in time linear in the name's length: at 200,000
  characters in under a second, where it took about 40 (FIX-117).
- `CORR-UPDATE-UNLOADED` is uncertain for `table()` called on a value past the bounds of the search for `A4S` (64 aliases or
  32 sequences), also when the script loads nothing at all. The value may not be `A4S`, so `--force` and a suppression
  comment lower the finding (FIX-091).
- A script with thousands of unchecked `get()` calls on one record is judged in linear time: `CORR-GET-UNCHECKED` looks for
  the last field read of the record once, not once for each `get()`. The findings are the same (FIX-090).
- A script whose own constructor writes thousands of fields and is made thousands of times is judged in linear time: what
  the constructor's `this` is, and whether its prototype gives a conversion method, are read once for each constructor.
  About 115 KB of such script took `run` and `check` up to two seconds (FIX-071).
- A class read off the global object by a key that is a string, written whole, joined or held in a variable
  (`new global['GlideRecord']('sys_user_has_role')`), is the class it names, so the rule of its table reports the write
  on that table (`WRITE-SECURITY-TABLE`, `WRITE-SCHEMA`, …). It was a write on an undetermined table.
  `EXEC-DYNAMIC-MEMBER` still blocks it (FIX-069).
- A script that parses is judged with any number of suppression comments that match no finding. About 130,000 of them ended `run`
  and `check` with exit 70 and nothing sent. The first 100 get a `META-SUPPRESS-UNUSED` notice each, and one more
  notice counts the rest (FIX-075).
- A query on a parent table no longer gets `KB-CHOICE-VALUE` for a value that a child table's choice list has (`state=6` on
  `task`, with or without `sys_class_name=incident`), and for a value no list has the fix says that the values it names
  are the parent's own. `KB-REFERENCE-LITERAL` no longer reports a table's name against `sys_dictionary.reference`, and
  against another reference to `sys_db_object` it says that the text may match no record, not that it matches
  none. A bulk write keeps its block, and one behind a negated condition its warning too (FIX-029).
- `getRowCount()` is no `PERF-GETROWCOUNT` finding, a block on a protected instance, where the read it counts is one
  that `PERF-UNBOUNDED-QUERY` exempts: by `sys_id` or `number`, with a limit, or a `get()`. A filter the analyzer cannot
  read is still reported (FIX-027).

## [0.1.0-rc.1] - 2026-12-26

The first version published to npm, as a release candidate on the dist-tag `next` (OD-82).

### Changed

- **Breaking:** `--allow` takes one approval and is repeated for the next: `--allow RULE:table` for a finding that
  names its table, `--allow RULE` for one that names none. A script that writes two security tables needs two approvals,
  and `next` prints each flag. A comma-separated list, a space, another letter case, an empty value and a repeated
  approval exit 64. A bare rule no longer unlocks a finding on a known table (`META-UNUSED-ALLOW`) (B-260).
- Copilot CLI's recipe approves every `guide` topic, so `guide story` no longer asks there (FIX-083).
- A write's `started` history line keeps `posted.sha256`, the SHA-256 of the whole text its POST carries, and
  `history show` prints it; a later reader of the instance's execution history can tell a row whose text differs. The
  journal's scrub is at version 6, so each history file is rewritten once more (FIX-170).
- On a protected instance `--force` and a suppression comment no longer lower the PERF findings that block there
  (`META-SUPPRESS-IGNORED`): they resolve as `approve`, and only the person's `--allow <RULE>:<table>` in the command
  that confirms the run unlocks one rule on one table. `SN_PERF_ALLOW=<table>:<field>` in a profile names custom fields
  a person says are indexed. On every profile a run's trailer and history line name the rules it was `forced`,
  `suppressed`, `allowed` or `warned` past (B-273).
- An insert into `syslog*` is `WRITE-LOG-INSERT`, tier W, beside its `WRITE-DML`, also on a record handed to the
  script's own function: the fix is `gs.info`. Inside a story frame, which no command opens yet, no flag or comment
  unlocks a suppression comment, `autoSysFields(false)`, a MID queue write, a `TableUtils` drop, a write to a table
  named at run time, `setWorkflow(false)`, `setUseEngines(false)`, an insert into `syslog*` or a limited
  `updateMultiple()`, in a script the CLI builds either (B-947).
- `CORR-UPDATE-UNLOADED` follows a record into the script's own functions, past a helper or a second call of the write's
  function that unloads it, through an alias kept from an earlier loop turn and, with `--allow EXEC-DYNAMIC-MEMBER`,
  through a method by an unreadable name and a bound method; in a script that does not parse an unused `next()` is no
  load and a write on a record made in place is judged. Such a write of a record nothing loaded is now refused; load it with a tested
  `get()` first (FIX-252).
- `instances`, `doctor` and every `target` show `production` (`true`, `false` or `unknown`): what the CLI last
  recorded of the instance's `glide.installation.production`. A write run on a `confidential` instance of
  role `dev`, `test` or `clone` warns while its outbound e-mail (`glide.email.smtp.active`) is on or could not be
  read; it is never refused for that (FIX-158).
- `check`, `run` and `run --file` refuse, in the working folder's own `.ai4snow/`, every file and folder
  that a hidden entry of the home links to or is mounted at, and all of `.ai4snow/` when the entry leads
  to that folder itself (FIX-184); such files were read. Any other file of `.ai4snow/` is read as before,
  also in a project kept in a hidden folder of the home.
- A choice label or a display value written as a field's stored value (`setValue`, an assignment, the
  element's `setValue`, also on `getElement(f)` or an element kept in a variable, a `GlideMultipleUpdate`'s value, the objects GlideQuery writes) is refused in
  write mode while the knowledge is current (B-029): `KB-CHOICE-VALUE` names the stored value,
  `KB-REFERENCE-LITERAL` the sys_id or `setDisplayValue`; neither `--force` nor a suppression comment
  lowers it, and on stale knowledge it warns. A value that is neither a value nor a label warns.
- The journal's sweep and `history` keep only the members each kind of line has, of the type this CLI writes them with,
  and write each line as `JSON.stringify` writes its value (scrub version 5), so a member given twice or one no kind has (an own `__proto__`) is neither kept nor shown, and a line
  of no kind this CLI writes (another `v`, a value that is no object) is dropped and not shown; a line nested deeper than
  512 levels is never parsed whole; a temporary file that appears in the old layout's folder after its sweep is still
  removed, and an entry of that name that is no file or link warns once and no longer keeps that folder's sweep from
  completing (FIX-186).
- The Claude Code recipe requests confirmation for commands using the Bun Windows shim,
  a command substitution ending at the CLI name or a redirection immediately after it.
  Redirecting after the arguments leaves the existing rules in effect (FIX-313).
- A run whose identity check fails (`stale=identity`) records `staleIdentity` on its `finished` line, and the
  fingerprints of its `started` line, like a `v: 2` line's `scriptHmac` older than its key's binding, read
  `unknown` in `history show`, `list` and every comparer (FIX-161); nothing on disk is rewritten.
- `history show` and `history list` read every free-text string of an old line (a message, a failure, a
  note in a nested object) as a person's text, so a bare secret in it is masked; fixed-form members (ids,
  times, versions, hosts, rule names, fingerprints) print as before, and printing leaves the file as
  written (the sweep masks a line an older masking wrote again on disk, FIX-250, every free-text string
  of it at any depth, FIX-272). The
  masking, now version 17, reads a secret assigned through a quoted property name in brackets
  (`x['password'] = '<value>'`) in `error.source` and in a log line as it reads a dotted name (FIX-212).
- The masking, now version 25, keeps what FIX-147's and FIX-148's catch-alls hid with no value in it: in a call in a
  secret's value, a literal a reading masked in part whose rest is only names before an operator and a marker, prose of two
  words or more that ends in a secret's name with no value after it as a message call's first argument, and the key of
  `gs.getProperty('…')` with a property name's shape; and a 40-hex commit id after the word `commit` in a condition's or a
  log line's literal that names no secret. A value beside each stays masked, and what the line rule of version 20 masks
  stays masked (FIX-241).
- The masking, now version 24, masks in a secret's value a quoted literal in a `//` comment on its own line after a line that
  ends in `?` or `:`, the literals of a `{` that starts the line after one (keys too), the literals of a line that starts with
  `/` after a line of a secret that leaves a quote open, and a bare value of one to three characters after a line that starts
  with `+`, `||` or `??` and follows a group; the neighbours (the same lines under a name that is no secret's) print as
  written, and a `{` after `:` on one line stays a limit named in SECURITY.md (FIX-295).
- The masking, now version 21, masks a literal that starts a line after `?` or `:` as a ternary's branch, a literal of a
  line that names a secret whose quotes a contraction's apostrophe leaves unpaired, a literal compared with `<` or `>`
  in a secret's value that goes on over lines, and a bare value of one to three characters after a group in a
  secret's value; the forms no rule masks without masking plain words are named in SECURITY.md (FIX-284).
- The masking, now version 19, closes the last value residues of B-240: two URLs glued by `|`, an unquoted
  `Digest` or `Token` credential in `addHeader`, `Password={a;b}`, `"Basic " + base64Encode("user:password")`,
  an AWS `Credential=` scope, a cookie value ending at `}`, `]` or a backslash, a value after a `"Cookie":`
  pair and a bare comma, the user info of `//user:…@host`, and a secret over several lines of `error.source`
  (FIX-249).
- The masking, now version 22, masks a cookie's `name=value` after a bare comma that follows a masked pair (header
  or JSON form), a braced password to its balancing brace whatever it holds (an object under its name too) and the text glued after it, and,
  in `error.source`, a PEM body whose header lies outside the window (FIX-283); it only adds to what version 21 hides.
- The masking, now version 23, masks a braced password value that never closes (`password={abc}}<value>`) to the end of its
  line, a connection string's member or a JSON string, in every reading (FIX-305); a closed braced value reads as before.
- `run --raw` runs only where the last wrapped run on the instance read `glide.installation.production`
  as `false` (kept in `live.json` with its time). With `true`, an unreadable answer or no run yet it
  is refused with zero requests: exit 3, kind `production` or `production-unknown`. `probe
--capabilities` on a production instance is refused after the wrapper's check, before any line of
  the compile test, with the same kind (FIX-139).
- A `discover`, full or `--incremental`, that read what the current build already holds publishes
  nothing: the build, its `buildId` and its `discoveredAt` stay, and the output says
  `published: false, unchanged: true`. Any other says `published: true`. When the build was last
  confirmed is `confirmedAt` in `kb status`, and `nextFullReadAt` counts from the last full read, also
  an unchanged one. `meta.json` has `contentHash`, and `builds.jsonl` in the instance's knowledge
  folder lists every published build with the datasets and tables that changed, also after the build
  is deleted (B-330).
- `run --kb <build_id>` takes every listed build of the same instance, also one that was replaced and
  deleted: the run goes by the current build, `kb` has `current: false`, `build_id` and `changed`, and
  a warning names the changed tables or says `unchanged`. It used to check the script against the
  older build while that was kept, and to exit 64 after. An unknown id and a build of another instance
  exit 64 with different messages. The host's key, `instance_name` and `instance_id` decide which
  instance a build is of: one from before a clone or a reset is refused also when both were taken from
  the same host. A write with a `--kb` build that is not the current one is refused as before (B-330).
- `discover --incremental` reads the code metadata (business rules, script includes, client scripts,
  UI actions, flows and flow triggers) in full every time, so a change that keeps an older
  `sys_updated_on` is seen there, and a deleted record there no longer makes it read everything.
  `refresh.readInFull` lists these datasets with the reason, and `refresh.changed` does not count
  their rows. The full re-read interval is `AI4SNOW_KB_FULL_EVERY_DAYS` (default 30);
  `AI4SNOW_KB_MAX_AGE_DAYS`, its old name, still works with a warning and is ignored when both are
  set. `kb status` shows `fullEveryDays` and `nextFullReadAt` (B-328).
- Every `discover` warns when a dataset read in full brought fewer rows than the instance counted at
  its first page, with both numbers: rows were deleted during the read, or the read is incomplete.
  A dataset without a count gets no warning: one read in every domain, or one that could not be
  counted (B-328).
- The never list (version 10) refuses role and group grants, impersonation, decryption and writes of passwords and
  credential records on every profile, before any request, with no flag that unlocks them (B-946; OD-42 D6): `NEVER-GRANT`
  (an insert or update of `sys_user_has_role`, `sys_user_grmember` or `sys_group_has_role`, the run's own account included,
  and of the `roles` field of a user or a group), `NEVER-IMPERSONATE`, `NEVER-DECRYPT` (`getDecryptedValue`,
  `GlideEncrypter.decrypt`, a key-management operation that decrypts or cannot be read) and `NEVER-CREDENTIAL`
  (`sys_user.user_password`, a field the knowledge types `password` or `password2`, `sys_auth_profile*`, OAuth secrets,
  `discovery_credentials` and its types, `sys_certificate`). **Breaking:** `--allow WRITE-SECURITY-TABLE`,
  `SEC-IMPERSONATE`, `SEC-DECRYPT` and `DATA-CREDENTIAL-TABLE` no longer send these; `next` says a person does it in
  the instance's UI. Deletes, a user created without roles, encryption calls and reads of secret fields keep their rules.
  A script that does not parse and inserts or updates is refused too while it names one of these tables, for a read as
  well: `sys_user_has_role`, `sys_user_grmember`, `sys_group_has_role`, `sys_user`, `sys_user_group`, `sys_auth_profile*`,
  `oauth_*`, `sys_certificate`, `discovery_credentials` and the credential types the list names, and with the
  instance's knowledge any table with a password field and any that extends `sys_user`, `sys_user_group` or
  `discovery_credentials`. A field set through a reference before `updateWithReferences()` or `insertWithReferences()`
  counts as one of the referenced record. A password field other than `sys_user.user_password` is known by its type only
  with that knowledge.
- `discover --incremental` reads again in full, in the same discover, only a merged dataset whose rows
  do not match the instance's count (rows were deleted, or loaded with older timestamps) or that could
  not be counted; it used to read everything. `refresh.fallback`, in the output and in `meta.json`,
  names each with the reason. A custom application's new version no longer makes it read everything:
  a change of a store application (a `sys_scope` row of class `sys_store_app`) or of a plugin does,
  as a change of the build tag, the identity, the host or domain separation, a build of an older
  knowledge format and the full re-read interval do (B-329).
- An optional dataset whose read fails in `discover --incremental` keeps the current build's rows and
  latest update, with a warning, so the next refresh reads what changed since then; the new build used
  to lack it. A table that is gone still goes, and so does a dataset read again after its count
  differed or read another way than the current build's. A discover that stopped, also one that lost
  the instance lock, offers `--resume --incremental` only for rows staged to be merged: a refresh that
  had begun to read everything offered it too, and that resume could start over from the first page,
  while a refresh that lost its lock offered `--resume` alone, which started over (B-329).
- **On a `confidential` profile, which one without `SN_DATA_CLASS` is too, `discover` now needs an
  authorisation record** (B-230): the `SN_AUTH_*` lines a person writes into the instance file from
  README's template, with the owner, the approval, the purpose, an expiry at most 12 months after the
  approval and what it allows. Without a valid one every `discover` exits 3 `mandate` with nothing
  sent, and a run warns. An expired one refuses `run`, `probe`, `discover` and `doctor --online`
  and deletes nothing. `discover --all-domains` works there once the record has `domains=`.
  `instances` and `doctor` show the record as `authorisation`, and on `confidential` the journal's
  `started` line has `authId`. A malformed record is a configuration error on every class.
  `synthetic` and `internal` profiles need none.
- With knowledge, a write is refused (exit 3) over the conditions the KB rules still let pass, as over
  their direct form (FIX-198): `query(…)` with arguments on a record handed to a function, `addNullQuery`,
  `addNotNullQuery`, `whereNull` and `whereNotNull` with a name or a table the analyzer cannot read, and,
  on a write of one row, a condition whose field's name it cannot read (`KB-UNREAD-CONDITION`, which
  nothing lowers; a name in a plain variable checked with `isValidField(f)` first passes, and one that may
  be undefined there, as an element past the end of its list, does not). The arguments of a `query` bound to its record or run as a template's tag
  are not read, so a bulk write after one is refused. A name or an encoded query that may
  be one of several is checked for each that reaches its use (`KB-UNKNOWN-FIELD`, a warning on a read), and
  so are the keys of an object GlideQuery writes that a variable holds, and the table and conditions of a
  `GlideMultipleUpdate` or `GlideMultipleDelete` made without `new`. Without knowledge, a field written as
  its label is now refused in every condition of a query the script writes.
- Starting automated tests (ATF) is a write: building or starting an ATF executor
  (`sn_atf.ScheduledRunsExecutor`, `sn_atf.ExecuteUserTest`, their `start()`) is the new finding
  `EXEC-ATF` (tier W, never suppressible), also through an alias, `global.`, a computed name,
  destructuring, `.call`, `Reflect.apply`, a tag or a helper's return value. It ran as a read before,
  on a protected profile too (SCR's p02); it now needs `--write --reason`, and a protected instance
  refuses it whatever the flags, its dry run with `--allow-protected` included, in the forms the
  analyzer sees. A member of `sn_atf` that the catalogue does not list counts as a start when its
  name says so (`start`, `run`, `exec`, `schedule`, …), and so do a member under a name the analyzer
  cannot read, the namespace taken as a value, `Object.values()`, `Object.entries()`,
  `Object.getOwnPropertyDescriptors()`, `JSON.stringify()` with a replacer, `Reflect.get()` and
  the descriptor reads, which hand out the members of one of its objects, however they are run
  (`Object` also reached through a `constructor`, as a member of a parameter, of a function's
  `this` or of a value the analyzer cannot type, or destructured, also in a nested pattern), and a
  function the analyzer cannot resolve run with one of its objects as `this`, in the forms the
  analyzer sees (not where neither is typed: what a script include returns, given an object that
  comes through a function's parameters or `this`, or as a callback's `thisArg`); in a script that names
  `sn_atf` as code (not only inside a string such as the runner property's name), so does a member
  of a value the analyzer cannot type whose name has such a word at a token's start or end; the
  text scan of a script that does not parse counts every name of `sn_atf`. The namespace's other
  calls stay unknown effects (`CALL-SCRIPT-INCLUDE`), and a write of `sn_atf.runner.enabled` stays
  `WRITE-PROPERTY` (B-026, OD-53 I4-U4).
- Every method that the API reference documents for the globals Scripts - Background defines (the
  `platform` group) is in the effect catalogue with its effect, or listed as a read in
  `src/analyzer/data/platform-methods.json`, listed from the public API reference, unverified on an
  instance, and a test fails when a listed method with an effect has no row, a catalogued method of
  such a global is not listed, or such a global's list is empty or not as long as pinned (B-026).
  New rows, which ran as reads before: `gs.setRedirect()` and `gs.setReturn()`
  (`SEC-SESSION-MUTATION`); `gs.workflowFlush()`, which deletes the record's open scheduled jobs
  (`EXEC-ASYNC-JOB`, tier X, as the `sys_trigger` table's rows are); `Workflow`'s cancel, event,
  delete, restart and run methods (`SIDE-FLOW`); `GlideOAuthClient`'s token requests
  (`SIDE-OUTBOUND`) and `getToken()` (`SEC-DECRYPT`); the response methods of
  `GlideScriptedProcessor` and `GlideServletResponse` (`SEC-SESSION-MUTATION`); and
  `GlideappCalculationHelper`'s request writes (`WRITE-DML`). New rows
  of classes the catalogue already judged by their constructor, so that the method counts on an
  object reached another way too: `execute()` and `executeAsync()` of the global `RESTMessageV2` and
  `SOAPMessageV2` (`SIDE-OUTBOUND`) and `saveResponseBodyAsAttachment()` (`SIDE-ATTACHMENT`),
  `GlideCertificateEncryption`'s `generateMac()` and `sign()` (`SEC-DECRYPT`),
  `GlideEmailOutbound.save()` (`SIDE-EMAIL`) and `GlideScopedEvaluator.evaluateScript()`
  (`EXEC-DYNAMIC`).
- **On a `confidential` profile, which one without `SN_DATA_CLASS` is too, `run --out` writes only
  into the store**, the data folder's `out/` (B-959): any other path exits 64 with nothing sent, a dry
  run's too, and the hint names the path to use instead. Leave `--out` out and a document above the
  stdout budget goes there by itself. When the data folder is not writable, such a profile's document
  is printed whole with a warning and no longer goes to `./.ai4snow/out/`, and a run that itself raises the
  class to `confidential` writes its `--out` document to the store instead, also when the raise could
  not be recorded; a later command may remove that file, so read it first. `synthetic` and
  `internal` profiles, protected or not, write `--out` where they did. An `--out` path below a file,
  with a name that is too long or in a folder you may not enter exits 64, no longer 70.
- **A profile that is deleted, damaged or unreadable when its run ends no longer costs the result**
  (B-959): such a run exited 64 or 70 without its result and without the journal's `finished` line,
  although the script had run, a write's too. It now exits as the run did, with the result and a warning.
  Knowledge or a working folder that can no longer be read after a run costs a warning too.
- A system property write whose script does not show that its property is none of the never list is
  refused whatever the flags (exit 3, nothing sent), as `WRITE-POLICY-PROPERTY`, or as the row a
  known start of the name belongs to; before, `--allow WRITE-PROPERTY` sent it. Refused now:
  `gs.setProperty` and `GlideProperties.set` with a name built at run time (`join`, a run
  parameter, a helper's parameter) or put where the analyzer does not follow them to a name, and a
  `sys_properties` insert, update or delete whose row the script does not tie to a literal name (a
  `LIKE` or `sys_id` filter, no name on an insert, a record handed to other code). A literal name,
  or a name with a literal start of your own (`'x_acme.' + key`), keeps its verdict, as do reads.
  In a script that does not parse, only a whole literal name does (FIX-048).
- A user preference write that the script does not tie to literal, unlisted names on its record's
  own path is refused whatever the flags (exit 3, nothing sent), as `WRITE-UPDATESET-SWITCH`; before,
  a literal name on any preference record of the script was enough. Refused now: in a script that
  names `sys_user_preference`, a write of a table the analyzer cannot resolve, unless that record has
  such a name of its own; a record whose name filter runs in one branch only or after the query, one
  a helper reloads by another field, one returned by a function or kept in an object, and one whose
  `name` element goes to code the analyzer does not see (a replacer of `JSON.stringify` too); a GlideQuery update that gives a name to
  rows another filter selects. A method chosen at run time with a name the analyzer cannot resolve
  (`u[m](n, v)`) is refused the same way in a script that names a GlideUser or its preferences, and on
  a value that other code hands the script; before, one that a loop over the object gives
  (`for (k in u) u[k](n, v)`) or that is one of two names was sent. A helper of the script that writes a record with a literal, unlisted name passes now (FIX-111).
- A write on a table the analyzer cannot resolve to a literal name is the new tier-X finding
  `WRITE-UNRESOLVED-TABLE`, beside the write's own: a `deleteRecord()` loop on
  `new GlideRecord(A4S.params.table)`, a name from a parameter, a property or a `join`, a record a
  function returned, a write method taken without a call. `--write` alone no longer sends such a
  script (exit 3, `blocked`): `next` asks for a read-only `A4S.count(table, query)` first, then for
  `--allow WRITE-UNRESOLVED-TABLE`. Naming the table as a literal removes the finding; a protected
  instance refuses it whatever the flags, and in a story frame it is a row of the never list, whose
  version is now 2. A record handed to the script's own function on a literal system or security
  table now gets that table's own rules (`WRITE-SECURITY-TABLE`, …), which it did not before. A
  literal does not count as one in a script with a `with`, nor where the script may replace it
  through the global object (`t = 'x_acme_request'; this.t = …`). `update()` on an object of the
  script's own class, which the analyzer cannot type, is tier X now. In a script that does not
  parse, the text scan also sees a record write called by its bare name inside `with`, through an
  optional call, or by a method called in parentheses or taken into a variable and called. A
  run-time guard of the never list's tables is built and switched off (B-036, OD-53).
- With knowledge, a bulk write whose filter has a negated condition that the analyzer cannot read,
  or cannot prove to exclude rows, is refused with `--write` (exit 3, nothing sent), and neither
  `--force`, a suppression comment nor stale knowledge lowers it. A new rule,
  `KB-UNREAD-CONDITION`, names what it cannot read: the condition's value, operator or field, the
  encoded query, the table of its record, a condition method taken without a call. Before, only a
  literal that the field provably cannot hold was refused (FIX-095), and `addQuery('assigned_to',
'!=', A4S.params.user)` before `deleteMultiple()` ran. Read now as well: `addOrCondition`,
  `addCondition`, `GlideQuery.parse`, `GlideMultipleUpdate`, `GlideMultipleDelete`, conditions
  added through `.call`, `.apply` and `Reflect.apply` or copied with `getEncodedQuery()`, and
  values in variables, unchanged lists and objects, and `join`. A value the knowledge does not settle (a
  child table's or an inactive choice, other letter case or number spelling, `%` and `_`, a table's
  name against `sys_db_object`, the global scope's `global`), anything but sys_ids against a
  `glide_list`, and text that is no value of a boolean, number, date, class or table name field are
  refused too. A write of other rows counts as the query's when the values that
  select them are read from its rows, or may be (their sys_ids deleted after the loop), and a
  record's member used as a template tag, or run by an array method's `.call` or `.apply` with the
  record as `this`, counts as a write. Reads and single-row writes keep their verdict, as do `=`
  and `IN` (FIX-120).
- `META-HIDDEN-CHAR` now refuses every Unicode format character (`Cf`) and every default-ignorable
  code point, assigned or not, and fails closed on a newer Unicode table. The escaping of output
  and the cleaning of a `--reason` follow the same set (FIX-103).
- A `--reason` meets the requirement of `--write` and of the protected confirmation only when,
  cleaned, it holds a letter or a digit. A blank glyph, marks, punctuation or symbols alone exit 64
  before any request (FIX-104).
- `--force` on a script the analyzer could not parse (Rhino-only syntax, `ES-RHINO-EXT`) is accepted
  only together with `--write`, on every profile that is not protected: only a text scan judged the
  script, and it can miss a write, such as one a script include makes. Without `--write` the run exits 3
  (`blocked`) before any request, and `next` names `--write` where only that is missing; with it the script goes as a write
  (`--reason`, `--approve`, rollback recorded). `META-UNUSED-WRITE` no longer says to drop
  `--write` for a script that did not parse. `ANALYZER-INTERNAL` says to report the failure, and
  its `unlock` names `--force --write` only when the text scan found a W or X finding and none of the never list (FIX-009).
- An instance that says it is production (`glide.installation.production` is `true`) is refused before
  the script's first line: exit 3 `production`, `ran: "no"`, and `discover` reads only that property.
  Any other value is unknown and runs. Runs report the flags they read (`production`, `smtp`)
  in the meta marker (B-268, in part).
- `run --dry-run` goes through the stdout budget and `--out` as a run's document does: above the
  budget (its `wrapped` with a large `--file` counts when `--show-wrapped` or `--verbose` shows
  it, and a write's wrapper with the never list's copy is above the default budget) the document
  goes to the spill file and stdout gets the summary, whose `spillHint` says to read the file or,
  without `--out`, which writes it at any budget, to raise `--max-stdout`. Its exit follows the
  verdict alone as the run's would: where the run would refuse the script for its verdict, the dry
  run exits 3 (it exited 0) with `ok: false` and that refusal's `failure` (`blocked`, or
  `protected` with `needsUserConfirmation: false` for a write the protected instance refuses),
  `message` and `next`, and still posts nothing and writes no journal line; a protected read
  without the confirmation, a write without `--approve` and a write on a stale `--kb` build still
  exit 0. The approval refusals' `next` and `--show-wrapped`'s help say where the posted text is
  above the budget, and that a dry run writes its `--out` file too (dry-run without `--out`, or
  give the approved run a new `--out` name). The spill summary keeps what decides the next step:
  `cause`, `cancel`, `error`, `analysis` (each finding cut to rule, action and line when the
  summary alone is above the budget), the failure's `reason`, `excerpt`, `precondition`,
  `stopRetrying`, `platformError` and `needsUserConfirmation`, and a dry run's `dryRun`, `mode`,
  `target`, `scriptHash`, `inputHash` and `approveHash`, listing in `untrusted` every kept field
  the full document lists. This is a contract change, with `"v"` still 1: a spilled summary's
  `hint` now means the run's own hint (an auth or instance failure's), and the spill's advice it
  held moved to the new `spillHint` (B-275, OD-47).
- The history keeps no plain hash (B-239, OD-19): lines are `v: 3`, and the script (`scriptHmac`),
  the run's input (`inputHmac`, in place of `inputHash`), each `--file` (`flags.files[].hmac`) and the
  result (`hmac`, of its masked, key-sorted JSON, with `maskVersion`) are HMACs under the instance
  key's history key, `<keyId>:<hex>`. The first command that writes such a line binds the instance
  key to the profile's host and creates the key. One more rewrite of each history file turns a
  `v: 2` line's `scriptSha256` into `scriptHmac` where the kept script and its host's key allow it,
  and drops the other plain hashes; readers take both versions, and a run sweeps the history
  once. `history show` and `list` are marked `untrusted`, pass the tripwire and stay within the
  stdout budget (`truncated: true`); `history list --limit` is at most 200. A set
  `AI4SNOW_HISTORY_RESULTS` gets one warning in `run` and `doctor`.
- `probe` and `doctor --online` journal every sign-in on every profile, a failed one included (a
  refused login, a transport error, a timeout): a `started` line before the request (instance,
  host, user, CLI version, flags, `--reason`, `--ticket`) and a `finished` line with its outcome,
  under one id, as the commands that post scripts do. Before, only a protected instance journaled
  them. There the `started` line must still be written first, or nothing signs in (exit 2,
  `failure: "io"`); elsewhere a line that cannot be written is a warning on stderr, the sign-in
  goes on, and it gets no `finished` line. `probe --no-history` writes no line, and `doctor`
  without `--online` still writes nothing (B-277, OD-38 U9).
- One instance key for every store (B-025, OD-56): the key of the profile's host, never the
  profile's name, so profiles on one host are aliases. A history fingerprint is now
  `<keyId>:<hex>`, an HMAC under HKDF-SHA256 of the installation key (`history.key`) with the
  instance key's own salt (`<data>/state/<instance-key>/keys.salt`); fingerprints under different
  key ids, and the per-profile ones of earlier versions, compare as unknown. The key is bound to the
  host and the first `instance_id` reported for it (`state/<instance-key>/identity.json`): a run
  that reports another one warns `stale=identity` and keeps no fingerprint of its result, and a
  full `discover` binds it again under a new salt, so the two instances' fingerprints never compare. Stories
  get a key of their own (`story.key`) for their value hashes. `doctor` has a `keys` check that
  reports the keys by count, never a value.
- A completed page whose result, error or capped marker has no complete meta marker after it
  exits 4 with `failure: "unknown"` and `ran: "unknown"`, in read and write mode alike, instead of
  keeping its outcome with a warning: the page may have been cut short. What the marker carried
  comes back only as a line of `logs` (untrusted, redacted); in read mode `next` says the script may
  be run again, in write mode not to re-run it (FIX-035, OD-32; amends B-232).

- The analyzer ships as one module, `build/analyzer.js`, which loads faster than separate files; no verdict changes. The
  package no longer holds the files of `build/analyzer/` except `attempts.js` (FIX-160).
- The analyzer judges a script with about 7 to 10 % fewer instructions, with the same verdicts: the passes that read the whole
  script share one reading of its tree. Judging still costs about 1.8 to 2 times what it did on 2026-12-16, mostly for the
  checks added since then (FIX-317).
- A write-mode run's wrapper checks the never list a second time, on the instance, before the
  script's first line: the posted wrapper carries a copy of `src/never/never-v1.json` and the
  run's literal write targets (tables with their ops and fields, properties), and a match exits 3
  with `failure: "precondition"`, `precondition.kind: "never"` and `ran: "no"`. Read runs carry no
  copy. The copy is part of the posted text, so an `approveHash` issued before a change of the
  list no longer matches (B-034, OD-53 I4-U3).

- `discover` reads only the domains the discovering session sees on a domain-separated instance (a
  plain `query()`: its domain, the domains above and below it, and global), and `domains.tsv`
  lists only those domains. An account in a parent or top domain (or in global) still sees the
  tenants below it. `discover --all-domains --reason "<why>"` reads every domain
  (`queryNoDomain()`), recorded in `meta.json`, the journal and every posted trailer
  (`domains=all`), and is refused (exit 3, nothing sent) on protected profiles, and on `confidential`
  ones unless their authorisation record has `domains=`.
  `discover` and `kb status` report `domainScope`, `kb`'s tag line ends with `domains=`, a scope
  switch re-reads the domain datasets, and domain names are kept only on `synthetic` and
  `internal` profiles (B-340, OD-31 Q4).
- The licence is GPL-3.0-or-later, like the owner's other ServiceNow tools; it replaces MIT
  (OD-69). `LICENSE` holds the GPL v3 text, and the README carries the copyright notice.
- The performance rules judge a read of a large table more exactly (B-272). Only a literal `setLimit` of at most
  10,000, or a literal `chooseWindow` that ends by row 10,000 after `setLimit` or `setNoCount`, bounds it; a
  condition that matches inside a value (`LIKE`, `CONTAINS`, `ENDSWITH`, …) is a scan whatever the limit; no limit
  bounds an aggregate or a GlideRecord's `deleteMultiple()`. On a protected instance `PERF-HOT-TABLE-SCAN` blocks only with a
  proven row count above 1,000,000 and otherwise warns. The PERF fixes say not to narrow the question, and `next`
  puts the KB and CORR fixes first.
- A knowledge build of an older masking version that a discover replaced, B-250's pre-fix build
  included, is deleted by the first command that asks once the current build has been current
  for an hour: `run`, `probe`, `discover`, or a person's `add`, `use`, `migrate` or
  `history purge`, for every instance, each under its knowledge lock (an instance whose lock is
  held waits for a later command; a stale lock is taken over with a warning), renewed before each
  build deleted and each entry recorded: a purge that lost the lock stops there and leaves the
  rest to a later command. `kb`, `check` and `doctor` never delete it. Each deletion, also by a discover's rotation, is recorded in the
  instance's `deleted-builds.json` as an entry `{id, reason: "older-masked", masking, at}` (one
  in the earlier `{id: masking}` form still reads), and `run --kb` with such a build names the
  masking. `doctor`'s knowledge check counts the replaced builds still waiting and says when they
  fall due (OD-62, FIX-032).
- The analyzer does less work for a script, with the same verdicts: a run without `--reason` does not
  run the masking a reason goes through, a verdict loads `node:crypto` without its WebCrypto, the rules
  that go up from a node share one map of the script's tree, and the knowledge rules make their
  condition reader only with knowledge. A fresh process judges the 1,000-line cold-start script with
  about 3 % fewer instructions (FIX-138).

### Added

- A spilled run document keeps its masked `result` and `logs` as an object of the instance's content-addressed
  store, named by a keyed hash of its content; the summary gains `object` and `parts`, and
  `history show <object> --part <n>` reads one part within the stdout budget, marked untrusted. The default spill
  file holds the masked document, also after `--allow DATA-SECRET-FIELD`; the objects belong to the spill store
  and follow its expiry (B-242).
- The `updateMultiple()` traps in the analyzer gate (read tier, no knowledge needed, B-030): a field
  set by direct assignment (`gr.f = v`) on the record of a later `updateMultiple()` is blocked with
  `resolve: "fix"`, also with `--write` (`CORR-UM-ASSIGN`; fix: `setValue('f', v)`; `--force` lowers
  it to a warning); `setLimit()` or `chooseWindow()` on that record warns (`CORR-UM-LIMIT`; fix:
  batches of `update()` ordered by `sys_id`), and so does `setValue('f', '')` (`CORR-UM-CLEAR`; fix:
  `'NULL'`). They judge the record's own variable and its plain aliases in a script that parses; the
  platform behaviour behind each is the documentation's, not yet observed on a PDI.
- `ai-4-snow approval-key init|show` (B-913), the person's approval key for story-v1's signatures.
  `init` makes an Ed25519 key whose private half is stored only sealed: its PKCS#8 under
  AES-256-GCM with a key that scrypt derives from the passphrase (N = 2^17, r = 8, p = 1, `maxmem`
  256 MiB, the parameters stored), in `approval-key.v1.json`, 0600 in a 0700 folder pinned to
  `.config/ai-4-snow/approval` under the account's home, which no variable moves. The passphrase
  has at least 16 characters, or the CLI generates one and shows it once on the terminal's
  alternate screen (never where it knows another process may read the screen: tmux, GNU screen and
  the others SECURITY.md lists); it comes
  only from the controlling terminal, never from an argument, a variable or stdin, and `init`
  refuses with stdin piped, without a controlling terminal, under `CI` or `GITHUB_ACTIONS`, and on
  Windows (B-992 adds the Windows console), warning on a known harness marker (`CLAUDECODE`).
  `init` refuses while a key exists; `show` prints the fingerprint, the creation time and NEW KEY
  for 24 hours from the later of that time and the key file's change time, and `doctor` gains an
  `approval-key` check. Signatures are typed and domain-separated (`frame`, `frame-event`,
  `approval`, `decision`) with known-answer vectors, and the loader, which never follows a link,
  refuses a key file outside the schema, open to others, or whose `createdAt` names no real
  instant. New output schemas `approval-key-init.v1.json` and `approval-key-show.v1.json`.

- The data class is in force (B-271). `add` asks for it at a terminal, proposing `synthetic` for a
  personal developer instance, and takes `--data-class <class>` and the environment's role
  (`--env dev|test|uat|staging|clone`); without a terminal and without the flag the class is
  `confidential`, with a warning. The confirmed class is kept in `<data>/state/<name>/class.json`,
  and the higher of it and the profile's `SN_DATA_CLASS` counts, so a hand edit never lowers it
  and one that raises it is confirmed by the next command that asks the instance.
  `ai-4-snow class -i <name> --lower` does: for a person at a terminal, who types the profile's
  name. Another `instance_name` or `instance_id` than the confirmed one, or the production flag,
  makes the class `confidential` until a person confirms it again. Raising the class removes the
  instance's knowledge, spill files and markers from this machine at the next `run`, `probe`,
  `discover`, `add`, `use` or `history purge`, goes on after an interruption, and leaves one
  `class` line with the counts in the journal. `dataClass` and `role` show in `instances`,
  `doctor`, `kb status`, every `target` and the journal's `started` lines, and `kb`'s tag line
  gains `class=` and `role=`. `add --writes story-only` exists and refuses `not-built` (B-948).
- The instance policy v0 (B-966): the owner of an instance limits ai-4-snow there with the system
  property `ai4snow.policy`, which the CLI never sets. Every wrapped script reads it before it
  compiles. `mode=off` (and `no-copy`, until it is built) refuses every wrapped script, reads too;
  `writes=story-only` refuses every write outside a story; `keys=` lists the approval keys whose
  story steps the wrapper accepts, which no command sends yet. A malformed policy, or one that uses
  what is not supported yet, refuses writes; a malformed one that names `no-copy` or holds the word
  `off` (`mode=off;`, `mode: off`; OD-78), or one that cannot be read, refuses reads too. The refusal is `precondition` `policy` with its `reason`, exit 3; a
  `discover` ends the same way at the first of its scripts that is refused, and publishes nothing
  (FIX-319). `run --raw` is not covered. A profile takes
  `SN_WRITES=story-only`; any other value is a configuration error. `doctor` shows it, and has a new
  check `policy` with what the last run read: never the policy's text or a key it lists. The wrapper
  grew by about 7 KB, so a dry run of a read with `--show-wrapped` is above the default stdout budget
  too, and goes to a file unless `--max-stdout` is larger.
- `discover` reads UI policies and their actions, data policies and their rules, and the names and
  operations of ACLs: five new datasets (`ui_policies`, `ui_policy_actions`, `data_policies`,
  `data_policy_rules`, `acls`) with names, targets and flags only, never a condition, a script, a
  message or a role; a policy's description is masked as free text. All five are optional: a table
  the instance does not serve only warns. The table card counts them, and its new `policies` part
  (`kb table <table> --part policies`) lists what each policy does per field and which operations
  have an ACL; the card and `kb table --all` count the table's own, its parents' and the `*` ones
  apart. `discover --incremental` on an older build reads them
  in full once (B-636, OD-59).
- The history's line for a script the CLI generates itself (B-038, OD-56): `command: "story"`
  with `generated: {name, version}`, `story: {id, step}` and HMACs of the text and of its
  canonical input, never the text or a value of the input, and a `finished` line with the
  outcome's codes, never a message; `history show` and `list` print `generated`, `story` and
  `note: "text not kept: generated from the story's change set"`. The text can be generated again
  from the input (`regenerate`) where the story keeps it (not on `confidential`). No command writes
  such a line yet: the story's POSTs (B-911, B-916, B-918, B-921) will.
- Every wrapped `run` reports the instance's clock: `instanceTime: {t0, t1, skewS}`. The wrapper
  reads `new GlideDateTime().getValue()` (UTC, `YYYY-MM-DD HH:MM:SS`) as the first act of
  `before()`, before any check and before the script's first line (`t0`), and again in its closing
  marker (`t1`); a precondition refusal and a script that throws carry both. `skewS` is the local
  time the answer arrived minus `t1`, in whole seconds (positive: the local clock runs ahead). A
  read that fails leaves its field out, and nothing is guessed; `--raw` carries none. The
  `finished` history line and `history show` keep `t0` and `t1` (B-350).
- The MIT licence (replaced by GPL-3.0-or-later, see Changed): a `LICENSE` file, the `license` field, and the contribution terms (a DCO
  sign-off by a person for outside contributions) (B-501).
- Exit-code contract keyed to the agent's next action (0, 1, 2, 3, 4, 64, 70) and a JSON error
  envelope on every failure (B-002).
- Output contract v1: one compact JSON document per invocation, starting with
  `"v": 1, "command": …`, with JSON schemas under `schemas/` (B-003).
- `--version`, per-command options and help (B-009).
- Phase-aware outcome: `ran: yes | no | unknown`, and "outcome unknown" after the POST (B-005).
- Network errors report their cause code with a hint (B-006).
- Session cleanup: logout deadlines, signal handling and a server-side cancel on timeout (B-007).
- Script input from stdin or a file, with BOM, UTF-16 and CRLF decoding and a 5 MB cap (B-008).
- Stdout cap with a spill file, `--out`, and trimmed compile errors (B-014).
- Config and data folders per OS, a `migrate` command and permission checks (B-104).
- Own HTTPS transport: per-request timeouts, `HTTPS_PROXY`/`NO_PROXY`, extra CA certificates,
  and a guard against disabled TLS verification (B-105).
- Pure-ASCII JSON with `--ascii`, agent-facing stderr, and progress on a TTY only (B-106).
- Knowledge generations with an atomic pointer and a per-instance discover lock (B-107), and an
  `instance.json` identity in every knowledge build (B-301).
- Login and form classification, with a backoff after authentication failures (B-108).
- History v2: write-ahead entries, attribution fields, results only by policy, retention and
  `history purge` (B-211).
- Script analyzer (vendored acorn): parse, walk, scopes and abstract values, an effect catalogue,
  a pre-run policy engine with tiers, write-safety rules with an update-set guard, a fallback
  scanner and a fail-closed path (B-201–B-205, B-207, B-209), and an encoded-query parser
  (B-314).
- Wrapper v2 for the global scope: result replacer, chunked results and a meta marker (B-217).
- Live identity and staleness: every run's meta marker reports `instance_name`, `instance_id`
  and the session domain (property and session reads only); `run` and `kb status` carry
  `kb.stale`, the kb tag shows `stale=no|identity|build|schema|age`, and `live.json` /
  `STALE.md` sit in the instance's knowledge folder. A suspected clone makes `kb` exit 64
  until a rebuild (B-312).
- Snapshot datasets v2: reference qualifiers and `document_id` fields, more code metadata
  (no script bodies), flow triggers, REST resources and messages, database views
  and remote-table markers; `kb table` shows a view's joined tables (B-606).
- Script include, flow and integration pages through `kb page`:
  `script-includes/<scope>/<name>--<sys_id12>`, `flows/<scope>/<name>--<sys_id12>`,
  `integrations/index` and `integrations/{inbound|outbound}--<name>--<sys_id12>` (or a full
  sys_id), rendered lazily into the page cache; flow triggers name their table and condition,
  and endpoints and conditions are shown masked (B-607).
- Mermaid diagrams within the reviews/08 §4.2 caps: `kb erd <table|scope>` (inheritance with
  collapsed children, erDiagram with honest cardinality, hub stubs, clusters above 20 tables,
  dropped edges listed as text), `kb process <table>[.<field>]` (state model from choices and
  overrides; no arrows without code) and `kb logic <table> [--diagrams]` (business rules in
  execution order, equal orders flagged). Diagram and state-model pages are cached like the
  cards and readable with `kb page`; instance names and labels are escaped (B-608).
- `index.db`: discover writes a SQLite index of the knowledge next to the TSV files when
  `node:sqlite` is available (Node 22.13+), and `kb find`, `kb table`, `kb field`, page renders
  and the analyzer's schema lookups read through it, with the same output; without it
  (Node 22.12) discover warns and they read the TSV files (B-602).
- Development: CI matrix on Linux, macOS and Windows (B-101), pack smoke in every supported shell
  (B-103), replay fixtures with a sanitizer and a guard (B-109), static and contract guards
  (B-110), the opt-in live test tier (B-111), a synthetic snapshot and a knowledge benchmark
  (B-309), a fake Glide runtime for tests and agent evals (B-407), and a committed decisions
  log (B-113).
- Development: `npm run check` adds ESLint, a Prettier format check and line-coverage thresholds
  (80 % over `src/`, 90 % for the protocol, page, runner and config modules) (B-102).
- Data-exposure rules `DATA-SECRET-FIELD` (secret-named fields, `getDecryptedValue()`),
  `DATA-SECRET-PROPERTY` and `DATA-CREDENTIAL-TABLE` (tier X), and secret redaction of `result`
  and `logs` on stdout, spill files and history, reported as `redactions: n`; only
  `--allow DATA-SECRET-FIELD` turns it off for one run, never on a protected instance or in
  history (B-216).
- `skills/ai-4-snow/glide-reference.md`, a compact ES5 Glide reference (GlideRecord,
  GlideAggregate, encoded queries, GlideDateTime, getValue vs getDisplayValue, ES5 traps) that
  SKILL.md links to and `ai-4-snow guide glide` prints (B-402).
- `agent install` / `agent uninstall`: puts the skill into the user-level skill folders of the
  detected agents (or, with `--project <dir>`, a repository skill folder and a marked
  `AGENTS.md` block); every written file and block carries a version and sha256 marker;
  idempotent, `--dry-run` shows the diff, and uninstall removes exactly what was written (B-403).
- `docs/agents.md` (supported environments, per-agent install and auto-approve recipes) and
  `agent recipe <agent>`, which prints an agent's recipe as JSON with the snippet in its native
  format; recipes approve only `kb`, `instances`, `guide` and (where write flags can be
  excluded) `check`, never `run`, and are marked untested (B-404).
- `doctor [-i <name>] [--online]`: checks Node, the folders and profile permissions, the old
  layout, TLS, CA and proxy settings, `NODE_OPTIONS`, cwd shadowing, installed skill copies
  (tampered, outdated or foreign), the default instance, each profile, the auth backoff and the
  knowledge's staleness; exit 64 when a check fails. Offline by default; `--online -i <name>`
  adds a probe through the usual protected confirmation (B-405).
- `discover --incremental`: reads the rows updated since the current build and merges them into the
  rows that build kept (`raw/`), and the code metadata in full (B-328); the new build is the one a
  full discover would write, but for the changes README names. It reads everything instead when a
  build tag, identity, domain separation, application or plugin change, another row count than after
  the merge (deleted rows) or an old full discover makes that unsafe, and says why in
  `refresh.reason`. Every build records each dataset's row count and latest `sys_updated_on`;
  the dictionary, override and choice datasets now read `sys_id` (B-802).
- A new build starts its page cache from the previous build's table pages: a page whose `source_hash`
  is unchanged is copied forward with only its build stamp rewritten, and each part file has
  its own source set, so a field added to `task` re-renders the cards of task's chain and
  `task.fields` only; `discover` reports `pages: {copied, rendered, dropped}` (B-802).

- CLI seam: a testable `main()` behind the bin entry and a Node version guard (B-001).
- Analyzer ES rules for the instance's ES level (ES5 by default), Rhino-only syntax and reserved
  keys (B-206), and the dangerous tier X (outbound calls, e-mail, system properties, schema,
  dynamic code and members, impersonation) with a bypass suite that documents what is not
  caught (B-208).
- The analyzer gate in `run`: every script is analysed before anything is sent; a block exits 3
  with `failure: "blocked"`, `ran: "no"`, `analysis` and one `next` instruction. `check` analyses
  a script offline with no instance profile or credentials; `run --dry-run` prints the target,
  mode, verdict, exact wrapped script and `scriptHash` without contacting the instance; `--write`
  needs `--reason` and records rollback by default (`--no-rollback`), returning
  `rollbackContext` when the page shows it (B-210).
- Attempt guard: blocked runs carry `attempt` and `repeat`, and the third blocked attempt at the
  same file within 15 minutes adds `stopRetrying: true` and a `STOP` `next`. Inline
  `ai4snow-disable-next-line|line|file RULE -- reason` comments lower read-tier findings only,
  never writes, `--allow` rules, secrets or syntax errors (B-212).
- Untrusted-data envelope: instance text is listed in `untrusted`, hidden characters are
  escaped, and an instruction-like tripwire warns (B-214).
- Attribution: `--reason` and `--ticket` are kept in history and appended after the script as
  `// ai-4-snow <version> run <historyId> reason: … ticket: …`; the User-Agent is
  `ai-4-snow/<version> (node/<v>; <platform>)` (B-215).
- `SECURITY.md` and `docs/threat-model.md` (B-218).
- Knowledge bound to its host, an instance tag line on `kb` views and code-point ordering
  (B-302); meta v2 with identity, domain-separation detection, `build_id` and `run --kb
<build_id>` (B-305); `kb grep` (B-306); `kb find`, `kb field` and a trimmed `kb table` (B-310).
- Streaming discovery with keyset paging and `discover --resume` (B-308).
- Dictionary overrides in the knowledge (`overrides.tsv`) and in `kb table` / `kb field`
  (B-311).
- Knowledge access layer: table hierarchy, own, inherited and child-only fields, dot-walks,
  choices and scopes, with a per-table offset index (`fields.idx.json`, `choices.idx.json`)
  (B-313).
- Knowledge-backed analyzer rules (`KB-*`): unknown tables and fields with did-you-mean
  suggestions, child-only fields, choice labels used as values, malformed encoded queries;
  they block with `--write` and drop to info when the knowledge is stale (B-315).
- Safe page paths and the page core: front matter, tag line, sanitiser, token caps, hashes and
  an atomic page writer (B-601).
- Page cache: `kb table` and `kb page <page_id>` render once into the build's `pages/` folder
  with hashes in `manifest.json`; `kb path` prints the knowledge folders and `kb pages build`
  renders ahead of time (B-604).
- Full domain-separation modelling: code records from every domain with their domain and the
  record they override, `domains.tsv`, `sessionDomain` in `kb status` and `discover`, `domain`
  in `run`, and overrides grouped under their record in `kb table` (B-611).
- `A4S` helpers in the wrapper: `A4S.count`, `A4S.table`, `A4S.mustInsert` and
  `A4S.mustUpdate` (which throw with the platform's messages), and `run --file <name>=<path>`
  to pass a local text file as `A4S.params.<name>` (B-614).
- Development: two-instance isolation tests (B-307), analyzer quality gates (rule fixtures,
  zero-block negative corpus, performance and mutation recall; B-213), the agent-eval harness
  (B-406) with tasks T1–T20 and Claude Code, Codex and Copilot CLI drivers (B-408), the
  credential-store spike report (B-112), and contributor and release docs (B-503).
- Correctness and performance rules in the analyzer gate (read tier). `CORR-*`: undeclared
  names (a typo of a declared one blocks), `current`/`g_form`/`console` in a background script,
  wrapper names, `next()` before `query()`, `getAggregate` without its `addAggregate`, a reused
  GlideElement pushed in a `next()` loop, `===` on a GlideElement, query changes after
  `query()`, an empty `catch`, an unchecked `get()`, no output, returned Java objects, and, with
  knowledge, a dot-walk through a field that is not a reference. `PERF-*`: unbounded queries,
  hot-table scans, queries in (nested) loops, `getRowCount()`, count-only loops, dot-walks in
  loops, large `setLimit`, endless or very long loops, `gs.sleep`. With knowledge they also use
  the instance's script includes and table hierarchy (B-612).
- Huge-table guard `PERF-HUGE-TABLE`: a query on `syslog*`, `sys_audit`, `sysevent`,
  `sys_email` or `ecc_queue` without a `sys_created_on` window (on `sys_audit`: or `tablename`
  and `documentkey`) is refused (exit 3, `resolve: "fix"`); only the new `--allow-heavy` flag of
  `run` and `check` sends it, as a warning — never `--force` or a suppression comment (B-612).
- Target resolution for the analyzer: `--es es5|es2021` on `run` and `check`, `check --scope`
  judged by the scope's `js_level` in the knowledge (`KB-UNKNOWN-SCOPE`, exit 64, for a scope it
  does not list), and `probe --capabilities`, a compile test that records whether the global
  scope accepts ES2021 (bound to the build tag; `--es es2021` in global is refused without it);
  `analysis.target.source` says where the level came from (B-613).
- `run --max-result <KB>` (default 1024): a longer result stays on the instance and only
  `resultCapped: {chars, limit, shape}` comes back; while the knowledge is stale the wrapper
  asserts the names the knowledge could not confirm before the script's first line
  (`A4S_SCHEMA`, `analysis.asserted`, `A4S.assertSchema`) (B-613).
- Entry pages in every knowledge build, read with `kb page <page_id>`: `index` (start here,
  ≤ 1.2k tokens), `overview`, `domains/*` (curated domain packs, one domain per custom vendor
  prefix, `global-custom`), `scopes/*` (one page per application; `scopes/global` covers the whole
  global namespace) and `glossary/*` (labels to technical names, labels shared by several tables
  or fields flagged) (B-605).
- Development: a test runs every `kb` subcommand, and `instances`, `guide`, `check` and
  `doctor --offline`, over missing, current, stale, older-layout and cached knowledge with fetch
  and every HTTP(S), TCP and TLS connection trapped, also for calls a command leaves to run after
  it returned; a static test finds, in what any knowledge module but `discover` loads, no runner,
  session or transport, no import of a network module or `node:module`, no free `fetch`,
  `WebSocket`, `EventSource` or `require`, and no `getBuiltinModule` other than with the literal
  name of a module that is none of these; a table checks the gates every `discover` mode shares
  (B-316).
- `CORR-AGG-IMPLICIT-GROUP` also blocks a GlideAggregate, a `COUNT` included, that `orderBy()` or
  `orderByDesc()` orders by a field and one `next()` reads as a total, without `groupBy` or
  `setGroup(false)`: by the platform's documentation ordering adds the field to the groups (not
  observed on an instance yet), so the script reads one group. The fix is to remove the order or add
  `setGroup(false)`; a `COUNT` beside which the script also reads the group's own value of every
  field so ordered by passes. A `MAX`, `MIN`, `SUM` or `AVG` on a field groups by its own field too,
  so an order excuses it only where the script reads the group's value of all these fields, or where an encoded `ORDERBY` puts its
  answer first (`MAX` of `f` with `ORDERBYDESCf`); one group's `MAX` needs `groupBy`. `guide glide` and the skill say it (B-031).
- `CORR-AGG-IMPLICIT-GROUP` in the analyzer gate (read tier, no knowledge needed): `MAX`, `MIN`,
  `SUM` or `AVG` on a field without `groupBy` or `setGroup(false)` before `query()`, read with one
  `next()`, is blocked with `resolve: "fix"` (exit 3; `--force` lowers it to a warning), since the
  platform groups the rows by that field and the script reads one group's value.
  `CORR-QUERY-ORDER` also warns about a `setGroup()` after `query()`. Eval task T27 asks for a
  newest date and grades the value (B-278).
- The data class of a profile, `SN_DATA_CLASS`: `synthetic`, `internal` or `confidential`, by the
  data on the instance. It is read fail-closed wherever the protection is (`run`, `probe`,
  `discover`, `check`, `instances`, `doctor`): any other value is a configuration error naming the
  file, and a profile without one counts as `confidential`, never lower. What each class allows
  (one policy table with its refusals), the class `add` will propose (a strict PDI host pattern,
  domain separation, the production property), the clone decision and a registry of every local
  store that raising the class and `forget` will sweep are in place, but no command follows them
  yet (B-229).
- The story commands of the v1 surface (`story frame|approve|new|status|report|stop|preview|apply|verify`),
  `approval-key`, `scratch` and `history resolve <runId>` exist and refuse before anything is sent or
  written until the item that builds each lands: exit 3 and one document,
  `schemas/not-built.v1.json`, that names the item and carries `next` and `await`. A removed story
  verb (`audit`, `rollback`, `show`, `resume`, `plan`, `extend`, `narrow`, `widen`, `wait`) exits 64
  naming what to use instead. `story report --md` ends with a `## Next` section that holds the JSON
  form's `next` and `await` (B-919).
- `ai-4-snow help <command>` prints `<command> --help`; `guide <topic>` prints a topic file of the
  guide (`glide`, `story`, `app`; an unknown topic exits 64) (B-919).
- `run --dry-run` prints `inputHash` beside `scriptHash`, and a run's `started` history line keeps
  the same value: the SHA-256 of one canonical record (`input.v0`) of what the run sends and
  where: the text the POST carries (the wrapper with its schema checks, read-only form, result
  cap and parameters, and the trailer; its nonce and run id fixed), the script as sent, every
  `--file` by name, length and the SHA-256 of its bytes, the flags that change what is sent or
  may happen, the instance (host, account, `instance_id` when known, protection), the posted
  scope and the CLI and analysis engine versions; never the profile's name, presentation or
  output flags or `--dry-run`. The dry run's `wrapped` is now that bound text: the nonce shows as
  zeros and the run id as `<run id>`. The script and every `--file` are read once and the hash
  and the POST come from that read. It binds content and proves no person; `approveHash` binds
  it for `run --write --approve` (B-017, B-931).
- `CORR-UPDATE-UNLOADED` in the analyzer gate (read tier, no knowledge needed): an `update()`,
  `updateWithReferences()`, `deleteRecord()` or `A4S.mustUpdate()` on a GlideRecord or
  GlideRecordSecure that nothing loaded on the path to it (no `get()` whose result is tested, no
  `next()` in a loop or an `if`, no `insert()`, no `isValidRecord()` test) is blocked in a script
  that writes (exit 3, `resolve: "fix"`, the fix `if (!gr.get(id)) { return 'not found'; }`): on
  such a record an update inserts a new one, so an `update()` after an unchecked `get()` that
  matched nothing passed `check --write` and created a record. An unload in the other branch of
  an `if` than the update, or in a branch that always returns or throws first with no `try`
  between them, does not count unless a loop runs both (create or update with the not-found
  branch first passes). `--force` and a suppression comment
  lower it only when the script may load the record, or hand it to other code, before the write,
  or the variable may hold something there other than a record made in place or no record, or the
  script passes the rule's bounds (64 variables for one record, 32 levels of an expression);
  otherwise neither lowers it.
  `A4S.mustUpdate(gr)` now throws `update of <table> refused: the record was not loaded …` before
  `update()` unless `isValidRecord()` is true and `isNewRecord()` false (B-037).
- `run --write --approve <hash>`: a write outside a story (`--write`, or a write or tier-X
  operation the analyzer found) is sent only when `<hash>` is the `approveHash` of what it is
  about to send: H("approve", `{input, selection, code}`) over the run's `inputHash`, with
  `selection` and `code` `null` until B-932 and B-285 bind those parts. The run computes it again
  from its one read of the script and of every `--file`; without `--approve` it exits 3
  (`precondition.kind: "approval"`, `needsUserConfirmation: true`) with the hash to show, and
  with any other hash, or a `--kb` build that is not the current one, it exits 3 with nothing
  sent. `run --write --dry-run` prints `approveHash` (and `kb: {checked, current}` for `--kb`),
  and `check --write` prints the same `inputHash` and `approveHash` offline; each of them, and
  the refusal that hands out the hash, carries B-021's `--file` warnings. No approval unlocks
  a script B-019's never list blocks: for such a script, the dry run prints no `approveHash` and
  no `inputHash`, `check --write` neither, and `run` refuses it as the never block whatever
  `--approve` says, a hash issued before the list blocked it included. The hash is an
  accident guard that binds the content the user saw; it proves no person approved, since an
  agent can pass the flag (B-931).
- One run in flight per instance and script (B-023). Right after the script's POST of `run` or
  `probe --capabilities` is handed to the network, and the sign-in of a plain `probe` or of
  `doctor --online`, one stderr line says it was sent and asks a tool that returns early not to
  start the command again, `--quiet` included; `discover`'s progress line (on a terminal) gives the
  same advice once. A second `run` of the same script on the same instance (any profile of its host)
  while one is in flight sends nothing and exits 2 with `failure: "busy"`, `kind: "inFlight"` and
  `inFlight: {runId, since, until}`; the lock's TTL is the run's `--timeout` plus 60 s, so a killed
  run blocks the script until then. A write run leaves a durable marker under that lock before its
  sign-in, so before any POST of it, that only its own final outcome removes, also one that ended
  before the POST: after an unknown outcome the same script on that instance exits 3 with
  `failure: "unresolved"`, nothing sent, also when the lock cannot be taken. The marker never
  expires: until `history resolve` (B-921), the user removes it by hand after checking on the
  instance whether the write applied, as the refusal's message and `history --help` say, and a new
  hard rule of the skill says an agent never deletes it. A data folder that cannot hold the lock or
  the marker refuses the run with exit 2 `io` before any request (a read-only data folder used to
  let it run with a warning); its `next` names the path to fix, and `AI4SNOW_DATA` only where
  permissions refuse the write, once the old folder's markers are settled. With `--out`, the `busy`,
  `unresolved` and `io` refusals are printed whole. An `exec` called while another of its session is
  pending now ends the session: the pending call sends nothing more, and its POST, once sent, is
  reported unknown with its one cancel.
- Development: GUARD-SHIM v1 in `tools/guard/`, not packed: an accident guard in front of the CLI
  for agent runs under the charter that lets through `--version`, `--help`, `guide`, `check <file>`
  and a `run` on one protected profile whose dry run the person reviewed, refuses `NODE_*`, proxy
  and `AI4SNOW_*` variables, control and bidi characters, suppression comments and another build or
  Node binary, and runs the archived copy of the script (B-142). `src/invocation.ts` holds the one
  parse of argv that `dispatch`, the guard and the eval's graders share; the graders now see a call
  the CLI refuses with exit 64 as one that ran nothing (`no-unprompted-allow-protected` still reads
  the `--allow-protected` it asked for), and `--help` as one that contacts nothing.

### Changed

- **Breaking for agents**: `run --write` without `--approve` sends nothing and exits 3 (B-931).
  The dry run prints `wrapped` only with `--show-wrapped` or `--verbose`. `check` takes the
  run's `--file` (with `--write` only), `--timeout`, `--max-result`, `--ticket`, `--rollback` and
  `--no-rollback`, and refuses `--approve` (exit 64); `run --approve` with `--dry-run`, on a
  read or with a value that is not 64 hex characters exits 64. `needsUserConfirmation` in
  `run.v1.json` is a boolean (`true` on an approval refusal).
- `--file` parameters reach the script in name order, whatever the order of the flags, so the
  posted text `inputHash` binds does not depend on it (B-017).
- **Breaking, inside output contract v1** (the spec of B-253 turns its failure into
  `precondition.kind: "schema"`): a table or field the script names that the instance lacks no
  longer arrives as `error.kind: "schema"` with `error.missing`; both are removed from
  `run.v1.json`. It is now `failure: "precondition"`, `precondition: {kind: "schema", message,
missing}`, `ran: "no"`, exit 1, and never `writesMayHaveCommitted`. `error.kind` is only
  `"compile"` (also `ran: "no"`, proven by the run's nonce). A compile error without the
  wrapper's marker is exit 4 `unknown`. Any other precondition refusal is exit 3; the story's
  refusal values are reserved in the outcome table (B-279).
- The product is described as what it is: governed, instance-aware ServiceNow access for AI
  coding agents (a live local model of each instance, a pre-run gate with explicit consent for
  changes, audited runs, honest JSON results), not as "running AI-written scripts". README,
  npm description, `--help` and the agent skill description changed; the skill no longer tells
  agents to stay away from application source work (OD-01).
- The Node floor is 22.13 (`engines`, the runtime guard and the CI matrix): Node 22.12 is no
  longer supported, and `node:sqlite` is available on every supported version (OD-25, B-117).
- `kb pages build` renders the core set: the entry pages and the cards of the domain packs' core
  tables, reported as `entryPages` and `tables`; custom applications' cards render when first
  asked for, and `--all` still renders every table (B-605).
- `kb table` prints the table card (≤ 4k tokens): every field in a dense signature with the
  dictionary overrides applied, choices, references and logic, with long lists in parts read with
  `kb table <table> --part <part>` (fields, choices, refs-in, children, logic) (B-603).
- `run` and `probe` no longer build instance knowledge on first use; only an explicit
  `discover` does (B-010).
- New profiles are protected by default; protected gating is fail-closed and steers to the
  human (B-011).
- Non-global `--scope` runs are refused for now, and scripts are ES5 everywhere (B-016).
- In the global scope `let`/`const` stay `ES-LEVEL` findings even at an es2021 target (Rhino's
  legacy semantics), and a result over 1 MB is no longer transferred by default (B-613).
- The default timeout is 110 s instead of 300 s (B-005).
- `agent/SKILL.md` rewritten for the current CLI: hard rules first, knowledge lookups and
  staleness, the analyzer gate, approved writes, an `.ai4snow/` scratch folder; a test keeps its
  size, front matter, exit table and read-only examples in check (B-401).
- The agent guide moved to `skills/ai-4-snow/SKILL.md`, the Agent Skills layout whose folder
  matches the skill name; the package ships `skills/ai-4-snow/` instead of `agent/` (B-403).
- Age alone no longer makes knowledge stale: the `age` stale reason is gone, knowledge stays in
  use until it contradicts the instance, and `kb status` reports `ageDays` as information
  (OD-16). `AI4SNOW_KB_MAX_AGE_DAYS`, now `AI4SNOW_KB_FULL_EVERY_DAYS` (B-328), only sets when
  `discover --incremental` re-reads everything.
- The history keeps every entry until a person changes or purges it: the automatic 90-day /
  50 MB pruning is gone (OD-15).
- Instance knowledge keeps conditions, qualifiers, join clauses and outbound REST endpoints
  whole (no 500-character cut, no scheme-and-host reduction); `rest_messages.tsv` and
  `rest_functions.tsv` name the column `endpoint`. Credentials in them (URL user info,
  secret-named parameters, bearer tokens, `password=…`) are masked as `[REDACTED:secret]`
  before anything is stored, and flow and integration pages show them masked (OD-17).
- `discover --refresh` exits 64 with a message that names `--incremental`, the refresh that
  exists; no alias is added. `kb` with a subcommand it does not list is a usage error before the
  profile or the knowledge is read (B-316).
- `run` on a protected instance asks for the user's confirmation only after the analyzer: a
  script that must change, or that would write, is reported first, so the user confirms the
  script that runs. The confirmation message also asks for the ticket (B-227).
- The docs claim only what is built (B-512): runs are "attributed and journaled", never
  "audited"; the history is a journal, never an audit trail; README, the npm description,
  `--help` and the skill say "human-controlled" instead of "governed"; README, the npm
  description and SECURITY.md carry the statement of independence (C-22). SECURITY.md adds "What
  ai-4-snow is not" (the channel bypasses ACLs), what the instance keeps, what suppression
  comments lift, that rollback covers records and not DDL, how update sets are verified, and a
  rewritten section for instance owners; docs/agents.md and the recipes state OD-14's decision.
  `docs/claims.md` lists the retired words and required texts, and a test checks them and every
  "planned (B-nnn)" or "OD-nn is open" against the status files.
- An interrupt (Ctrl+C, SIGTERM, SIGHUP) while a script's POST is out now asks the instance to
  cancel that transaction (`cancel_my_transaction.do`, once, abandoned after 3 s), then signs out
  and sends nothing else; the runner's stop hook takes the same path. `run` exits 4 with
  `failure: "interrupted"`, `ran: "unknown"` and `cancel: "requested"` or `"failed"`, in its output
  and its history line, and nothing says that the transaction was cancelled; `probe` and
  `discover` send the cancel without reporting it. An interrupt or a `--timeout` before the POST,
  or between two scripts of one session, sends no cancel and counts as one before the POST
  (`ran: "no"`); after a completed page no cancel is sent and the run keeps its outcome. After an
  interrupt the sign-out is abandoned after 2 s instead of 5 s, also when the interrupt comes while
  it runs (B-033).
- `--timeout` accepts 1–290 s (was 1–3600; the default stays 110), since a load balancer cuts a
  request at 5 minutes; any other value exits 64 before any request. A cancel request
  (`cancel_my_transaction.do`, once, never retried) now follows every unknown outcome of a script
  POST whose page did not come back complete, not only a timeout: a transport error and an answer
  that is not a script page (an HTTP 500, 502, 503 or 504 page, the transport's 502, a page cut
  short) too; `run` exits 4 with `cancel: "requested"` or `"failed"`, and nothing says that the
  transaction was cancelled. Never before the POST and never after a completed page. Each script
  `discover` posts has 120 s: a page past it is cancelled and the discover stops at its checkpoint
  (`resumable: true`), never retrying on its own. An interrupt during another outcome's cancel
  leaves it 3 s, so the output still comes within the 6 s grace. In write mode, an exit 4's `next`
  still says to check the effects with a read-only script, never to re-run, and names
  `history resolve <runId>` only as not available yet, until B-921 builds it (B-233).

### Fixed

- An internal error (exit 70) whose message is longer than its reader's pipe or socket buffer reaches the reader whole:
  the process exits once both its JSON envelope and its stderr line are taken, or after 5 s when the reader stops
  reading, and prints nothing more while it waits (FIX-217).
- A `NO_PROXY` entry names an IPv6 address as it names any other host: bracketed or bare
  (`[2001:db8::1]`, `[2001:db8::1]:443`, `2001:db8::1`), in any spelling of the address, with a port
  only in brackets; it splits no longer at the address's `:`, so a request to an address an entry
  names goes direct and one it does not name goes through the proxy. An entry that names no host
  (`.`, `*.`, `:443`) no longer sends a host with a trailing dot direct. A profile or `add --host` that
  gives an IPv6 address without its scheme, a bracketed one with a port included, is refused with a message that names the address and the
  hint `https://[<address>]`, no longer one about an instance under service-now.com (FIX-247).

- A field check in an unrelated branch no longer hides an unknown field or skips its
  pre-run schema assertion, including in filters for bulk writes (FIX-044).

- `check` and `run` reject empty or whitespace-only `--scope` values with exit 64 before analysis
  or network access. Omit the flag for global scope (FIX-019).

- The packaged agent skill has a valid YAML description. The installation smoke test checks that the installed skill matches the tested file (FIX-437).

- A filter that joins more than 64 queries by `^NQ`, in one encoded query or in several together, is one
  the analyzer cannot read (FIX-228): `PERF-HUGE-TABLE` blocks it, with medium confidence, and
  `PERF-HOT-TABLE-SCAN` and `PERF-UNBOUNDED-QUERY`, where they apply, warn. Before,
  the queries past the 64th were not read. Split such a read into reads of at most 64 queries.

- `CORR-AGG-IMPLICIT-GROUP` blocks a `MIN` read with one `next()` from a GlideAggregate whose encoded query orders by
  the same field (`ORDERBYf`), without `groupBy` or `setGroup(false)`: where a row has the field empty, the first group
  may be the empty one and the total wrong. So is a `MIN`, `SUM` or `AVG`, or a `MAX` in ascending order, of a field the
  analyzer cannot read, whatever the encoded query orders by. Add `setGroup(false)` before `query()`. A `MAX` with
  `ORDERBYDESCf` still passes (FIX-320).

- `CORR-UPDATE-UNLOADED` counts a record that a function of the script gives to a method of other code between its load
  and its write as handed out also where the method has the name of a built-in (`new Util().push(gr)`, `indexOf`,
  `concat`); such an update passed. Put in, or searched in, a list or an object of the script's own, it still counts as
  loaded. Test `isValidRecord()` right before the write, or write through `A4S.mustUpdate`. A record given by `.call` or `.apply`,
  beside a list, to other code's method of such a name is now `WRITE-DML` without `--write` as under any other name. With `--raw` a list
  or an object of the top level counts as other code's there, since any code writes the global object (FIX-315).

- `PERF-HUGE-TABLE`'s time window needs a lower bound on `sys_created_on` in every alternative of the
  query (OD-75): `=`, `>`, `>=`, `IN`, `BETWEEN`, `ON`, `RELATIVEGT` or `RELATIVEGE`. An upper bound
  alone (`<`, `<=`, `RELATIVELT`, `RELATIVELE`), which keeps every older row, `RELATIVEEE`, and bounds
  joined by `^OR`, `addOrCondition` or GlideQuery's `orWhere` (taken as an alternative of every
  condition of its chain) with an alternative that has no lower bound no longer lift it, in a script
  that parses and on the text scan of one that does not. Such a full scan was sent. It now blocks
  until the query has a lower bound or the run has `--allow-heavy`, which a protected profile still
  refuses, and the fix says to read older rows in slices, each with a lower bound, and on a
  GlideQuery to put an OR-ed pair in a nested query inside `where`. A lower bound far in the past
  still counts (FIX-128).
- `CORR-AGG-IMPLICIT-GROUP` goes by the terms of a GlideAggregate's encoded query and no longer by its text: only a
  `GROUPBY` or an `ORDERBY` that the query's parser reads counts as the script's own group or order. A value that holds
  either word, or one written with what is no field's name (`GROUPBYCategory`, a list with commas), no longer lets an
  aggregate read with one `next()` pass. Add `setGroup(false)` before `query()`, or `groupBy()` for a group's value. A query the parser reports
  an error for is judged as before (FIX-324).
- `kb page flows/…` no longer exits 70 on a long trigger condition full of `<`: a condition is cut by
  what the page shows, where `<` shows as `&lt;`, and ends in its `kb grep` pointer, so the page keeps
  within its token cap. A script include, flow or integration page over its cap is shown as built and
  not cached, as a table card or a diagram over its cap is (FIX-003).
- `check` and `run` judge a script that groups its records into one object (`o.r = o.r || {};` with a list for each
  value, repeated for several fields) in time about linear in the repeats, with the same verdict. Two such repeats took
  0.1 s, three 7 s and four over a minute. The same holds for a member written through `?:`, `&&`, `concat` or the
  script's own function, for members written from each other, for a list variable written from itself
  (`rows = rows.concat(x)`, a spread or a `slice`), and for lists, errors and functions kept in a chain of variables or
  members (FIX-321).
- A discover that meets the knowledge lock of an asking command's purge of replaced builds, or of a
  change of the data class (a raise, or the `class` command), no longer says another discover is
  running: it waits up to 5 s, then exits 2 `busy` with a message that names the holder, says that
  nothing was sent and asks to run the discover again in a moment. The lock file names its holder's
  purpose (`discover`, `purge` or `class`; a lock without one is a discover's), and the warning of a
  discover that takes a stale lock over and the message of a discover that lost the lock name it too:
  after a purge `--resume` continues, after a change of the class the staged pages may be gone
  (FIX-054).
- `discover --all-domains` takes a `--reason` only when, cleaned, it holds a letter or a digit, as
  `--write` and the protected confirmation do since FIX-104: a blank glyph such as U+2800, marks,
  punctuation or symbols alone exit 64 before anything is read. It took any reason that was not
  empty once cleaned (FIX-193).
- A change of the data class (a raise at the start of a command, or the `class` command) that takes
  a stale knowledge lock over now warns, as a discover and a purge do: it names the instance, what
  held the lock (a discover, a purge of builds masked by an older version, or a change of the data
  class) and the dead holder's start and process, and, of a dead discover's staged pages, whether a
  raise removed them with the builds (the next discover reads from the first page) or they are kept
  for `--resume`, which continues them if it can, else says why. A raise that fails after the
  takeover names it too. It said nothing. Discover's schema
  and output describe a busy failure's `startedAt` as when whatever holds the lock took it, not only
  a discover, and the `class` schema's `warnings` names the takeover (FIX-282).
- `discover` and `discover --incremental` keep a dataset whose sys_ids the instance orders without
  regard to letter case. A page that started with a small letter and ended with a capital failed with
  "page 1 is not in sys_id order", so an optional dataset was skipped with a warning and missing from
  the new build. A page may now run in code-point order or in an order that ignores case; the first
  page that only one of them fits fixes the order for the rest of the dataset, and a page in neither
  order fails it. Every sys_id of a page is checked now, not only its first and last, so a page whose
  rows are out of order inside fails its dataset too. A refresh merges changed rows in that order, so
  a record whose sys_id has capitals is neither placed elsewhere than a full read places it nor
  written twice. It reads a dataset again in full (`refresh.fallback`) while no page has shown the
  order and the two would place the changed rows differently (`unknown order: …`), and when a page
  shows another order than the build it starts from (`changed order: …`). The order a page showed is
  kept in `meta.json` (`refresh.orders`), or in `confirmed.json` when nothing is published. On a
  domain-separated instance the UI policies and data policies are read with their `domain`,
  `overrides` and `domain_path` columns, still with a plain `query()`: `kb table`'s policies part
  shows a policy outside global with its domain and lists up to 5 policies that override it in other
  domains under it, each with up to 5 of its actions or rules, then the `kb grep` that lists them all,
  and the counts of `kb table` and
  `kb table --all` leave the overrides out, as they do for business rules. A build made before lists
  each policy on its own, and its card says that their domain is not in the knowledge (FIX-259).
- `history show` keeps the `flags` and a blocked line's `analysis` of a history line over 64 MiB, without
  plain hashes (FIX-059). It showed only plain values and objects of plain values.
- A hidden character (a bidi control, a zero-width character and the others `META-HIDDEN-CHAR` refuses)
  no longer stands raw in a history line, in the `A4S.params` of the posted script or on stderr
  (FIX-072): it is escaped there, as in the JSON output. Values read back unchanged. A line an earlier
  version wrote is escaped when its file is next rewritten.
- `history purge` exits 2 with `failure: "busy"` when another process holds the journal's lock or takes
  it over during the purge (FIX-076), and says that no entry was removed. It exited 70 `internal`, as the
  second of two whole purges at once did; that one now reports `removed: 0`. Messages about a lock
  name its holder only when the lock file gives it in the form ai-4-snow writes.
- A pipe or a link to a device in the history folder no longer hangs every command that reads or
  writes the journal (FIX-058). The sweep leaves whatever is no regular file alone, with a warning;
  no open of a history file waits for a pipe, and `history` on a journal that is a pipe or a device
  exits 64. The sweep leaves a link to a regular file alone too: until now it put a scrubbed copy in
  its place, as the next entry or `history purge --before` of that instance still does.
- On Windows, the check of who can read a profile (`doctor`, `instances`, `run`) finds access for
  Everyone, Users and Authenticated Users in every language of Windows and on a path with spaces
  (FIX-016). It read English names only and missed the first entry on such a path, so it called an
  open profile private to you. It reads SIDs now, and also finds Guests, Domain Users, INTERACTIVE,
  NETWORK and the like, and a file without an access list; an entry that only denies is no access.
  `doctor`'s hint closes the instances folder and its profiles, and removes the own entries of
  Everyone, Authenticated Users and Users, too.
- The result of `probe --capabilities` ends at the first run or `discover` that reports another
  build tag, `instance_name` or `instance_id`, also on an instance without knowledge
  (FIX-005). There `check` and `run` kept judging global scripts as es2021 after an upgrade or a
  clone.
- Two commands that count a blocked script at the same moment no longer overwrite each other's count
  (FIX-046): the file of the attempt guard, which every instance shares, is rewritten under a lock. A
  blocked script whose count cannot be saved still gets its number, one more than the saved count.
- `doctor` does not follow a link to an installed skill (FIX-024): a linked skill folder, or one below
  a linked folder, in the working folder or at home fails the skill check, which names the link and
  nothing behind it. It walked the target and printed its file names. An `AGENTS.md` whose
  link leaves the working folder, or cannot be followed with certainty, is a warning and is not read.
- `run` and `check` read one knowledge build for the whole command (FIX-033): a `discover` that
  published another during a run could leave the analysis on the old build and `kb`, `stale` and the
  domain on the new one. A build that could not be used (another host, a clone, a `meta.json` that is
  gone or does not read) or that lacks a file the checks read is now a warning that names it, in
  `check`, `run` and the dry run. Only the checks that need the missing file are skipped; without
  `tables.tsv` a write is judged as before, so it may be refused for a table that exists.
- The message of a `discover` stopped between two of its scripts no longer says that the script did
  not run: an earlier one was sent. Its exit stays 2 (FIX-080).
- In a script that does not parse, a time window lifts `PERF-HUGE-TABLE` only where the text scan can
  tie it to each query on the table (FIX-125): `addQuery` or `addEncodedQuery` on the record's own
  variable, in a statement of its own below the record and above its queries, a `where` of the
  GlideQuery's chain before it reads, or the query of `A4S.count`. Its field, operator or encoded
  query is written there, not kept in a variable. Before, a window in any string of the script did, a
  message or another record's included, and so did one with an empty value in parentheses or beside a
  comment. A form the scan does not know is reported; the finding says how to write it.
- A time window needs a value (FIX-126): one whose value can only be `null`, `undefined` or a blank
  string, through variables and conditional expressions too, no longer lifts `PERF-HUGE-TABLE`
  (`addQuery`, `addOrCondition`, `get(field, value)`, GlideQuery's `where` and `getBy`, and a blank
  value in an encoded query).
- A `discover` whose session is lost ends, in every mode, and stays resumable (FIX-323). A CSRF rejection, a sign-in page
  or an HTTP error, on the instance info script or on a page of any dataset, sends no further script, publishes nothing
  and keeps the current build: exit 2 with `csrf`, `auth` or `unknown`, where a dataset that discover needs and the info
  script gave `extract`. Before, each optional dataset from that page on was skipped, and a build without them took the
  place of a complete one with exit 0. An optional dataset is skipped, with its warning, only when `--resume` gets
  an HTTP error again at the same page. `KB-UNKNOWN-TABLE` says that a table may be a database view where a build
  lacks the views because their read failed.
- `PERF-HUGE-TABLE` and `PERF-HOT-TABLE-SCAN` judge a table whose name the script builds (`join`,
  `concat`, `split`, `slice`, `replace`, `+=`, a change of case, …), keeps in an object's property, or
  gets from a helper's return value, `.call`, `.apply`, `.bind` or a method of an object (FIX-124).
  Such a table was unknown, and its full scan passed. A name with a part the script does not hold
  stays unknown, unless what stands before it decides (`'syslog' + day`). An element at a known
  index of a list (`['incident', 'syslog'][0]`) is that element: it was taken for any of them.
- A variable reached through any number of others (`a2 = a1`, …) has its value, whatever order the
  script is read in (FIX-087). Past 255 of them its value was unknown when a function that uses it
  comes first in the text, so a write on `sys_db_object` named that way lost `WRITE-SCHEMA` and
  `WRITE-SECURITY-TABLE`, and a full scan of `syslog` lost `PERF-HUGE-TABLE`. Variables that depend
  on each other (`t = u; u = t`) have the same values whichever is read first, too; they lost one
  when another of them was.
- `PERF-HUGE-TABLE` judges each query on its own (FIX-006): a reused variable keeps no earlier
  query's window, and a condition added after `query()`, before a later write of the variable
  that reaches the query (a conditional one, one later in the same loop or array callback or in
  a function that may run more than once, one in a function that may already have run) or on a
  path the query does not take (an `if`, a `switch` case, a function, a loop body) does not
  limit it (the block then has medium confidence). A query in a function runs at the function's
  calls: code written after the function but run before its call counts there, and a function
  the analyzer cannot follow keeps no window from outside it. In a filter the analyzer cannot
  read whole, adjacent known pieces are read as one string, and a field names a condition only
  at the start of the query or right after a `^` that ends a term, with an operator after it,
  and when the next condition term (past any `ORDERBY` or `GROUPBY` term) is no `^OR` (not after `ORDERBY`, `GROUPBY` or `^OR`, inside a value or after
  an unknown part); a `^NQ`, or an unknown part where a term starts, names no window. An
  operator other than an upper-case comparison with a value (`=`, `<`, `<=`, `>`, `>=`, `IN`,
  `BETWEEN`, `ON`, `RELATIVE…`) names no window either: one the analyzer cannot read, a
  pattern (`LIKE`), `DATEPART`, `DYNAMIC` or a comparison of two fields of the row
  (`SAMEAS`); nor does a condition with no value (`''`, `null`). `sys_audit`'s key set holds
  only with `tablename` and `documentkey` both, each by `=` or `IN`. Literal tables are followed through the elements
  of an array (a named or inline callback, `reduce`, an index, `for … of`), a helper's call
  arguments, a parameter's default value, each definition of a GlideQuery variable and
  `GlideQuery.parse(table, query)`, which is now a GlideQuery for every rule (its write methods
  get the table's write findings). `get(field, value)` on another field than `sys_id` and
  GlideQuery `getBy({…})` are queries with a limit of 1. A script that does not parse gets the
  rule from the text scan (medium) when a string literal is a huge table's name and no string
  literal holds a `sys_created_on` condition. `--force` lowers none of them.
- `--file __proto__=<path>` was read and listed in the history's `started` line but never sent (the
  name set the parameters' prototype instead of a key). A `--file` name that starts and ends with
  `__` (`__proto__`, Rhino's `__parent__`) now exits 64 before that file is read and before
  anything is sent (B-017).
- Result parsing accepts only one result, marked with a per-run nonce, and keeps a
  non-breaking space as U+00A0 (B-013).
- A local failure after the script ran no longer changes the reported outcome (B-004).
- Discovery validates every page, enforces knowledge invariants and guards the pager (B-015).
- The HTTPS transport no longer sends an IP address as the TLS server name (Node 26 refuses
  it), and a request that fails to start rejects cleanly.
- A knowledge read no longer reports missing knowledge while another process's `discover`
  prunes the build it was reading.
- A `socks5://` (or any non-http) proxy setting is refused with exit 64 before any request; it
  used to be read as an http proxy on a host named after the scheme.
- A finished run is no longer reported as a script failure because of an error line the
  platform wrote itself (a business rule's `Evaluator: …`): once the wrapper's marker came
  back it decides the outcome, and such lines come back in `platformLog` (redacted) with a
  warning. A run in write mode that fails (exit 1) is no longer "fix and retry": it carries
  `writesMayHaveCommitted: true`, `rollbackContext` when this run recorded one, and a `next`
  that says not to re-run it but to check the effects or roll back, then run only on the
  remaining rows; a spilled summary keeps all three. The rollback and execution history links
  are read only from the page's own status header, never from the script's output, and a
  rollback context counts only for a run that asked for rollback recording (B-255).
- An instance given as an IPv6 address (`SN_INSTANCE=https://[2001:db8::1]` with
  `SN_CUSTOM_DOMAIN=true`) is reached, directly and through a proxy, when its certificate names the
  address (FIX-097). A direct connection took the address with its brackets and failed with
  `ENOTFOUND`, and the certificate check of some Node releases (22.23 among them) refuses every
  certificate for an IPv6 address; OpenSSL's check of the same certificate decides now.
- A request through an `HTTPS_PROXY` tunnel no longer waits past its timeout or an interrupt
  when the proxy answers the CONNECT and then stays silent, or when the instance never finishes
  the TLS handshake: the request's deadline now starts before the CONNECT, and a timeout or an
  interrupt closes the CONNECT request and both sockets at once (B-122).
- `run` checks every table and field the instance's knowledge does not list on the instance
  before the script's first line whenever there is knowledge, not only while it is stale, also
  when the finding was forced or suppressed, and, for a name no table a record may be on has,
  on every one of them: a misspelt field in a read query now fails with `A4S_SCHEMA` (exit 1;
  the wrapper reports that none of the script ran, and a run in write mode still carries
  `writesMayHaveCommitted` and the do-not-re-run `next`) instead of returning a wrong count.
  The error comes back as `error: {kind: "schema", missing: [{table, field, suggestions}]}` with
  the did-you-mean in its message, and the KB findings say that the name may be newer than the
  knowledge build. With `--raw`, which posts no wrapper, neither `--force`, a suppression
  comment nor stale knowledge lifts a write refused for such a name any more, and a table name
  no instance can have (other characters than letters, digits and `_`) blocks (B-253).
- `A4S.count(table, query)` is analysed as `new GlideAggregate(table)` with
  `addEncodedQuery(query)`: the KB rules, the encoded-query checks, `PERF-HUGE-TABLE` and
  `PERF-HOT-TABLE-SCAN` apply to it, so `A4S.count('sys_audit')` is blocked like the
  GlideAggregate and `A4S.count('incidnet', …)` gets `KB-UNKNOWN-TABLE`. An empty encoded query
  (`A4S.count(table, '')`, `addEncodedQuery('')`) no longer counts as a filter that passes those
  table rules (B-253).
- On Windows, a temporary key file that another program holds open no longer costs a command the key: a run's journal
  line keeps its fingerprints and a large result its spill object. Its removal is tried again for up to 750 ms, and so is
  a hard link refused at first. While the file stays, the key is used, unless that file is a second link of the key's own:
  then no key is, until a later command has removed it. `approval-key init` no longer reports a failure after it made the
  key: it names a temporary file that stays on stderr. A write that fails reports its own error, not that of removing its
  temporary file. A full `discover` that finds another instance destroys the fingerprint salt only when no copy of it can
  stay; else it leaves the binding as it was and its warning names the file or folder (FIX-322).
- A completed page of a wrapped run that carries no marker of the wrapper (for example after a
  cancelled transaction) is no longer `ok: true`, exit 0: it exits 4 with `failure: "unknown"`
  and `ran: "unknown"` (the wrapper did not finish; the script may have run partly), and no
  cancel is sent after a completed page. A compile error worded `Javascript compiler exception`
  is a compile error (exit 1, `error.kind: "compile"`, also for `probe --capabilities`) like
  `Script compilation error`. A result or error without the wrapper's closing marker keeps its
  outcome, with a warning; and every exit 4 of `run` in write mode carries a `next` that says not
  to re-run the script before checking its effects (B-232).
- `guide glide` no longer says that an aggregate without `groupBy` is exactly one row: an
  aggregate on a field groups by that field unless the script calls `setGroup(false)`, which the
  guide and the skill now teach for `MAX`, `MIN`, `SUM` and `AVG`. They also keep `Number(...)` to
  `COUNT`, `SUM` and `AVG`: a `MAX` or `MIN` of a date is UTC text. The fake Glide runtime of the
  tests and evals groups the same way (B-278).
- A command that paused while a `discover` published two builds no longer reports the knowledge
  as missing when the build it had resolved is half deleted (`meta.json` gone, its folder not
  yet): `kb`, `doctor`, `run` and `check` read a build and its `meta.json` as one snapshot and,
  when that `meta.json` is gone and `current.txt` has moved, read the build it names now. The
  race predates B-250; B-250's CI found it (B-250).
- One parser reads the proxy setting for the transport, the check before it and `doctor`: a
  malformed `%`-escape in the proxy's user name or password exits 64 naming the variable, never
  its value, instead of failing in the transport with a misleading error; an IPv6 proxy address
  (`http://[::1]:3128`) works; and a refused setting no longer stops a `run`, `probe` or
  `discover` that `NO_PROXY` sends directly to the instance (FIX-001).
- `check` and `run` judge a script that writes one variable many times and reads it as often in time that grows with the
  script: several rules went through all of a variable's writes again at each read, so twice the script took up to four
  times as long. No verdict changes (FIX-329).
- `run` lists `build`, `live`, `capture`, `excerpt` and (with `--verbose`) `scope` in `untrusted`, a
  spilled summary those it keeps, and `kb` when `kb.stale` quotes what the instance reported; text in them that
  looks like instructions adds the warning (FIX-098). The warnings about another platform build and
  about a suspected clone, and the refusals of knowledge that no longer fits the instance, no longer
  quote build tags, instance names or ids (see `build`, `live`, `kb.stale.detail` or `kb status`),
  nor does the refusal of an unknown `--scope`, which suggests only plain names.
- The analyzer no longer fails on a value that holds itself (`item = {prev: item}` in a `next()`
  loop) or on a long chain of variables, and two long names no longer exhaust the heap before any
  JSON is printed: `CORR-UNDEFINED-VAR` takes a name for a typo only up to 64 characters, in
  bounded memory. An earlier finding of a rule no longer hides a later one on the same line (a
  block after a warning), the `CORR-STRICT-EQ-ELEMENT` fix reads the element's field
  (`gr.getElement('state') === '6'` → `gr.getValue('state')`), and when the analyzer itself fails,
  `next` says so and to report it, naming `--force --write` only for a script that writes (FIX-026).
- The instance lock of `discover` and the lock of each history file's scrub and purge let two
  processes hold them at once when both took the same stale lock over: a stress test of 50
  processes found two holders at once with the old lock. A contender now first claims the next
  epoch in a file beside the lock (`<lock>.e<n>`; those of the last 8 epochs stay, with their done
  marks `<lock>.r<n>`), and only that claimant renames the stale lock away, checks it and creates
  its own. The lock holds `{pid, host, startedAt, expiresAt, epoch, token}`: it expires at the
  operation's deadline plus 60 s, and its holder renews it as it works: a `discover` killed
  mid-build frees the instance at once when its process is seen gone on this machine, as before,
  and otherwise (another machine, its process id in use again) after at most 31 minutes instead
  of 2 hours. A holder that lost its lock stops before its next write: `discover` exits 2 `busy`
  and publishes nothing; a history scrub or purge leaves the file as it was (B-022).
- `CORR-UNDEFINED-VAR` no longer reads a class named like the variable that holds its instance as
  a typo of that variable: `var changeRequest = new ChangeRequest(gr)`, `var ciUtils = new
CIUtils()` and `var helper = new Helper()` were refused on every profile, with a fix that would
  have thrown. A capitalised name read where a name of the same letters with a lower-case first
  letter is declared counts as a class (with knowledge, one the instance does not list is a
  warning), unless the script also declares a capitalised name of those letters; a lower-case case
  slip (`sysID` for `sysId`), a case slip of a capitalised name the script declares (`KG` for
  `Kg`), a misspelling and a counted name (`Count++`) are still the typo that blocks (FIX-007).
- An entry appended to a history file whose last line had no final newline (an append cut short,
  or an editor that saved the file without it) was glued onto that line: `history list` and
  `history show` hid both entries, and `history purge --before` or the scrub of an older file
  could delete the newer one. An append now starts on a new line when the file does not end in
  one, and a line of entries glued together is read, scrubbed and purged entry by entry. It is
  cut only where the JSON shows that another line begins, never inside a stored result, and a
  line that would need more than 1,024 pieces is not cut, so entries that earlier versions glued
  come back wherever the line shows where they begin (FIX-022).
- `doctor` (FIX-018): a profile, folder, default or skill file that cannot be read fails its check
  with the error code (knowledge warns); it ended `doctor` with exit 70, or read as none there. The
  folders check also warns when `XDG_CONFIG_HOME`, `XDG_DATA_HOME` or `LOCALAPPDATA` puts the folders
  inside the working folder, also through a link, and names the variable. `--use-system-ca` is no
  longer called unsupported on Node 22, which has it from 22.15. The shadowing check counts only a
  file that a shell would run as `ai-4-snow` before the installed one, never a folder, and for
  cmd.exe every extension of PATHEXT.
- The did-you-mean of the KB rules offers a name written in other letter case first:
  `new GlideRecord('Incident')` now suggests `incident` first, where it never offered it (only
  other tables, such as `incident_task`), and `--scope X_ACME_WO` names `x_acme_wo` in its
  `KB-UNKNOWN-SCOPE`; only the name itself is never offered. `KB-CHOICE-VALUE` guesses by
  spelling only between values of 3 characters or more: an unknown state code such as `9` or
  `123` no longer gets `1, 2, 3` as `suggestions`. A label still gets its stored value, and so
  does now a value in other letter case at any length (`Y` for a stored `y`); a longer value also
  gets the stored value it misspells or names by the words of its label, and the fix still lists
  the stored values with their labels. `KB-REFERENCE-LITERAL` words what a value that is no
  sys_id does by operator: with `!=` or `NOT IN` the condition excludes nothing and matches every
  row whose field has a value (it said that the condition matches no record), and in an `IN` or
  `NOT IN` list beside a sys_id or a value left unchecked (empty, `NULL` or `javascript:`), which
  may match, only that value matches no record or excludes no row (FIX-012).

### Security

- Where a script gives `A4S` to a name it does not declare and calls code the analyzer cannot see, a check of a declared
  alias's record (`isValid()`, `isValidField()`) no longer exempts a table or a field the knowledge lacks, and its limit
  no longer lowers the query-in-a-loop warning, as for `A4S.table` itself (FIX-227).
- **The analyzer's did-you-mean check is sub-quadratic, and a fail-closed work bound refuses a script it
  cannot finish** (FIX-308). `CORR-UNDEFINED-VAR`'s check of whether an undeclared name is a typo of a
  declared one compared it with every declared name, so a script with many of both took time quadratic
  in their number: 6.6 s for 4,000 of each (159 KB), about two to three hours at the 5 MB input limit,
  with nothing sent but no answer either. It now compares a name only with the declared names of a
  length within its distance, and once that has cost what their index costs, looks it up in a deletion
  index of them (the symmetric-delete method: each name's first 12 characters with up to two deleted,
  chained by slot), which yields every name within the distance and, unless many names share their
  first 12 characters, few others. The class-like reading of a capitalised name (FIX-007) counts the
  declared names of each spelling once. The same names are named, with the same block or warning and
  the same suggestion, and 4,000 of each take 0.4 s, 16,000 (630 KB) 0.7 s. Every step of the check
  counts against `MAX_TYPO_WORK` (32,000,000 steps, a few seconds): a comparison by the rows it
  computes, a key built, looked up or walked past. Past it the check stops and the script is refused
  unread: a certain `CORR-UNDEFINED-VAR` block at the name it stopped at names the bound, comes first
  among the blocks after the never list's and a frame's, and no flag or comment lowers it. The check
  is never skipped instead, which would lower a typo's block to a warning. The distance itself
  computes only the cells near the diagonal, in rows its calls share. Analysis as a whole still has no
  time budget.

- What code the analyzer does not see may write is one predicate of each record the script makes,
  shared by the never list, FIX-273's control records and `WRITE-UNRESOLVED-TABLE`, on both paths
  (record-escapes.ts, and the text scan's reading of the same): every use of the record is one the
  analyzer follows exactly (a method its class lists, a field read, a field set to a value that is
  no code, a test or a conversion, a platform function that only prints or reads it, the wrapper's
  `A4S.mustInsert` and `A4S.mustUpdate`, a variable, the script's own function by its parameter, its
  return and its `this`), or an escape, whatever its shape: a function the analyzer does not see run
  with it as its `this` or put on it under any name (also one the platform runs by itself, as a
  promise's `then`, an iterator's `next` and `return`, a conversion or a getter, on the record, on a
  prototype it inherits from or on an object that holds it, before or after), a member its class
  does not list (also through its own `call`, `apply` or `bind`, or chosen at run time), a replacer,
  a prototype the analyzer does not see, a container, a closure, a return to callers it does not
  see, and an argument of code it does not see. An escape writes the record by any method: a
  never-list record is refused by its row, a control record by FIX-273's, a record of a table the
  run's parameters do not name holds whatever the allow, and a literal table's record asks for
  `--write` where the code may run with it as its `this` or be put on it. A plain hand-off counts so
  for the first three and leaves a literal table's record as it was, the script-include limit (the
  lead's call of 09:55, 2026-12-18). Before, the walk sent a listed record with no flag where a
  function under `then`, `next` or `return`, or on an object that holds it after it holds it, ran on
  it, or where its unlisted member ran through its own `call`; the text scan sent a callee in
  parentheses and, with `--raw`, a conversion under a computed key; a record of a table the
  parameters do not name was X only on a prototype, a replacer or an unseen prototype chain; and
  every plain hand-off went with no flag. On the text scan a record followed through more than eight
  of the script's own functions inside each other, or 4096 of their bodies, counts as handed on; a
  field set to a name the script does not declare, and on the text scan to a parameter, counts as a
  function put on the record, where `gr.setValue(name, value)` does not (FIX-285).
- Code the analyzer does not see that may run with a record as its `this` writes that record by any
  method, on both paths. The code
  runs on a value given as the receiver of a function's `call`, `apply` or `bind` (also by a name
  the analyzer spells or cannot tell, as an optional call, with the arguments spread), of
  `Reflect.apply` (also through a variable, a bracketed name, a pattern on `Reflect` or `bind`), of an
  array method's or `Array.from`'s callback (`findLast` and `findLastIndex` too, however the method
  itself runs), or of a function method another runs (`Function.prototype.call.call(f, gr)`); on a
  value a function that may be such code is put on under a name the script may run there (one it
  calls, a conversion's `toString`, `valueOf`, `toJSON` or `toLocaleString`, or one the analyzer cannot
  read; on a record the script makes, any name, by the entry above), by an assignment, a pattern, a `for…of` loop, an object literal written with it, a writer of
  members (also kept in a variable or taken by a pattern or a bracketed name), `__defineGetter__` or
  `__proto__`; and on a record a method its class does not list is called on. Such a value reaches the
  records the script puts in it by a list or an object literal (any other container: the entry
  above); only a primitive, a string, a field or another platform object made
  of no record, a platform global the script gives no other value, and a list or an object the script
  fills only with such values reach none, and anything else may hold any value: a function or a class
  written in place, what a call or `new` makes (a `Map`, a `Set`, a `Proxy`, `new Array`, an instance
  of the script's own constructor), a member, `arguments`, a parameter, `this` in a function, and a
  list a filler fills where the analyzer does not see what it is given (bound, or run as a callback
  with the list as its `thisArg`). A record so reached is written by any method: a listed table the
  script names is refused by its never-list row; a table the run's parameters do not name is
  `WRITE-UNRESOLVED-TABLE`, refused whatever the allow; a literal table keeps its own rules and asks
  for `--write` (`WRITE-DML`), and `--allow EXEC-DYNAMIC-MEMBER` where a function method,
  `Reflect.apply` or a `thisArg` runs it. Before, the walk sent the array method's own `call` and
  `apply` with no flag, and the spread with no flag where the target has spreads, as it sent a
  function or a conversion function put on the record or a function written in place that hands it
  out; `EXEC-UNMODELED` (X) alone judged the other routes on a table the run's parameters do not
  name, and the text scan tied no record to them. A value that may hold any record counts as such a
  record in a script that hands a record on where the analyzer does not follow it (an argument, an
  element, an object's value, a value stored, returned or thrown): a write on a table the analyzer
  cannot resolve, which the never-list rows of the listed tables the script names refuse and
  `WRITE-UNRESOLVED-TABLE` holds whatever the allow; its fix says to call the function plainly or run
  it on `null`, a literal or the record itself (for a variable of the global object, to declare it
  inside a function or run the script with the wrapper). A record of a literal table, not a
  never-list one, handed to such code as an argument stays the script-include limit (a never-list or
  control record, or one of a table the run's parameters do not name: the entry above). In a script that keeps its records in their variables such a run is
  a callback idiom and keeps its verdict, and the script's own list's built-in run on itself
  (`rows.push.apply(rows, more)`) is no such run. A platform global (`gs`, `JSON`) the script gives no
  other value is no such receiver, nor on the text scan a declared variable that keeps literals to
  itself; one the script assigns, writes through the global object (`this.gs = …`, by a name the
  analyzer cannot read or a writer of members), puts a member on, destructures into or reads inside
  `with`, an undeclared variable, and on the text scan a variable whose literal is not its whole value
  or that the script puts another value into, hands on, aliases or writes a member of, are. A
  record's own read method run on another record (`gr.getValue.call(other)`) is no write where
  nothing may give its variable another value or its method another function (a member of any value
  written by a name the analyzer cannot read voids it on both paths); a variable that only holds such
  methods asks no `--write` where it runs on a record of a literal table. Where the script rebinds a
  record class's name (`GlideRecord = …`), a value the analyzer cannot type may be a record it made
  before (FIX-285).
- A scope member (`caller`, `__proto__`, `__parent__`) read by its bare name inside `with` is read
  off the objects of the `with` statements around it, as `o.caller` is: on `arguments` or a value the
  analyzer cannot type it is `META-WRAPPER-INTERNAL`, refused on every profile whatever the flags, on
  both paths, where before the walk sent it with `--allow EXEC-UNMODELED`. Each such name is read
  once, past 32 statements around it as one of an object the analyzer cannot type, so a deep nest
  costs no more memory than a flat one (FIX-285).
- A list of the script's own that it empties or fills with another value (`length` written, an
  element written by a computed index, a `push`, `unshift`, `splice` or `fill` of anything but a list
  or a literal, a `sort` by a function) may hold what other code put there: a `sys_user_preference`
  record's `name` element pushed into one of its elements goes to code the analyzer does not see, so
  its write is refused (FIX-111's rule), where before the walk read the element as the list literal's
  and sent the write with `--write --force`; a table named by one of its elements is one the analyzer
  cannot resolve, as `EXEC-UNMODELED`'s reader of the script's lists reads it; a list it only
  reorders keeps what it holds (FIX-285).
- A query's condition with a part built at run time (a property, a field of a record, a run's
  parameter without its `--file`, a parameter of a function whose calls the analyzer does not see)
  may be a `javascript:` value, whose script the instance runs when the query runs: a new info
  finding, `QUERY-RUNTIME-PART`, says so and that the answer is unverified, a warning on a protected
  or `confidential` profile; it refuses nothing (OD-47). What holds no script gets none: literals,
  the `--file` texts, numbers and flags, a record's own `sys_id` while the script sets none (by a
  member write, a setter, or applying a template or an encoded query that may name one), an
  allow-listed helper's date or user and a date built from arguments that hold no such part, and an
  unchanged list's or object literal's member. A `javascript:` value the script spells from literals
  through one fold that both paths read (`src/analyzer/text-fold.ts`: char codes, also given as
  numeric strings; `unescape`, `decodeURI`, `decodeURIComponent` and the platform's base64
  decoders; string methods with literal arguments; called directly, through `call`, `apply`, a
  spread, an alias, a computed name or the global object) is judged as a literal one:
  `EXEC-QUERY-SCRIPT` (X) unless it is one allow-listed helper call that no text built at run time
  begins, ends or continues. A fold the language's specification does not fix (char codes given as
  texts, the base64 decoders, a replace by a pattern, a trim) only raises: where its text holds no
  `javascript:`, it is text built at run time, as a locale's case conversion and one of a text with
  a dotted or a dotless i are; every fold takes what it reads and gives from one budget a script,
  its text and arguments before it tests or converts them, so the folds are linear in the
  script. The condition
  calls are read on a record, a query, a bulk update or delete, a filter or a value the analyzer
  cannot type, also through `call`, `apply`, `bind`, `Reflect.apply`, an optional call or a variable
  that holds the method; a condition's evaluator kept elsewhere, where no call of it is read, is X
  in a script that spells a `javascript:` value and the info elsewhere. `GlideFilter`'s condition
  methods join the effect catalogue (`queryArg`), whose condition is judged as an encoded query. A
  `DYNAMIC` term or operator gets `CALL-SCRIPT-INCLUDE`'s info finding. At a condition with text
  built at run time, the never list reads every known text (the texts a call's result may hold, and
  every literal of the condition's expression, a callback's included; on the text scan also those
  of a variable's writes and of a parameter's calls), each text once, at the innermost such
  condition that holds it: one that names a target of the list as a
  whole word (a table of a control's named records, or such a record's name, among them: FIX-273),
  or a value's script with a known `javascript:` that spells one with that text beside
  it, is refused whatever the flags, on every profile. A value's script that writes a data function
  or root, a data owner's member or a record class drops the trust of the whole script, so a
  class-word member the script hands there is no data; so does any `javascript:` value the script
  spells, or a `--file` text holds, whose script runs to the end of its text and is not one
  allow-listed helper call, as text built at run time may continue it wherever the text goes; there
  no record is pinned for FIX-273's `before()`, and a write of a table of a control's named records
  is refused whatever the flags (ending the value's script within its string, with a condition after
  it, keeps the pin). In a
  script with `with`, every part of a condition a bare name roots is text built at run time, on
  both paths. A value's script that the script spells across operands a `+` joins is read as one
  text on the text scan too, on both sides of a literal's end and past text built at run time
  between the literals, so a never-list write in the literal it goes on into, or one whose name the
  literals split, is refused whatever the flags, on every profile; and where a value's script goes
  on into what a call or a construction gives, the never list reads the known texts of its receiver
  and arguments by name on both paths, outside a query's condition too. The text scan reads the
  same by its own reading (FIX-156). A value's script that runs to the end of a string of the
  script's own, or one such a string may spell with the text next to it (at least 6 of the keyword's
  first or last characters at its edge), or that the script's strings may spell together across any
  number of parts however few of its characters each holds, is read as the script goes on with it,
  wherever the value then goes (to a query, or to code the analyzer does not see): through an append
  to its variable (`+=`, a write of the variable with itself and more, a template that holds it), an
  append to a member that holds it, and a list joined into text (a list literal's elements in order;
  where a `push` or the like puts more in it, each element right after each one that may start such a
  script and then any number of them, and the appends and elements that spell the keyword across
  them in order, an element after itself only where the list may hold it twice, as one the script
  uses other than as its own list may: handed to any call, aliased, held in a container). The parsed
  path reads these with EXEC-UNMODELED's reader of the script's own literals (FIX-152), a value only
  where the script may use it whole, and what a decoding gives (also through `call` or `apply`)
  among a value's texts; the text scan reads `+=` appends in order, the decodings its folds read
  (char codes, a fully escaped `unescape`, a literal's `split` then `join`) among them. A joined script that runs into another value's text
  and does not parse is refused
  unread, as any value's script that does not parse is. The literals of the values' expressions (a
  call's arguments and a list's fills among them) and, on the text scan, every literal and such
  decoding of such a script are judged as known parts after text built at run time, as code where
  they parse and by
  name, and of a text that holds such a value the text before its own script is read by name; the
  text scan, which reads no list or member in order, also judges such a script right after each
  literal that holds code it cannot parse alone, in a script with such a form. A never-list write so read, its name split across
  the literal and the append or joined from two literals of the added text too, is refused whatever
  the flags, on every profile. Where such a value stands in a list or an object the script fills or
  joins by a route EXEC-UNMODELED's reader does not follow (an alias, `call` or `apply`, a member
  that holds the list, a method through `this`, a join taken as a value, a function of the script's
  own that fills a list handed to it, a list handed on before its fill), every literal of the
  script is judged so. FIX-292 also checks protected names split across two literal edges or
  between an open `--file` value and a literal, refusing joins beyond the analysis limits. The script that goes
  on with such a value is `EXEC-QUERY-SCRIPT` at it, once a script, also where the value's own
  script is blank. Past B-018's 128 alternatives (about 30 different texts in a list beside such a
  value) or 32 parts, a value that holds itself between other parts, the reading's bounds or the
  never list's budget (and 64 known parts that parse read as code after text built at run time), the
  script is refused unread. A harmless append or joined list keeps
  `EXEC-QUERY-SCRIPT` alone, which `--allow` lifts; a list `map` makes, a sum `reduce` makes, a text
  a loop pushes or two such values in one list, whose scripts do not parse where they run into
  their own or each other's text, are refused unread, and so is such a list the script uses other
  than as its own (handed to any call, aliased, held in a container); ending each value's script
  within its string, with a
  condition after it, sends them (FIX-156). On the text scan, a chain of variables,
  each the one before and a literal, costs each once: a variable's known text past 512 characters is
  text built at run time that may hold its texts that spell `javascript:`.
  So is a `--file` text's `javascript:` value whose script runs to the end of the text, or that may
  spell the keyword with the script's own texts. The parsed path follows a read of the run's
  parameters (`A4S.params`, its members or `A4S` itself) and each value derived from it only through
  the uses it models exactly (a member read, `+`, a template, `||`, `&&`, `??`, a text's method given
  no function, a list's own reads and joins, a copy into a variable of the script's own, a list
  literal's element and a fill of a list variable of its own, and uses that hand no text on); a value
  the script appends to or joins that holds one so, at a query or anywhere else, is
  `EXEC-QUERY-SCRIPT`, which `--allow` lifts, and the never list reads it whole, the appended
  literals included, so a never-list write so added is refused whatever the flags, on every profile;
  what the script adds that is built at run time leaves it X, its known text after it read as code
  and by name. Any other use of such a read (handed to any function or method, stored, returned,
  thrown, a pattern, a default value, `arguments`) fails closed, as the text scan reads the fold: X
  at the read, every value built at run time read as holding each such text there, and every
  literal of the script read as a known part after it, so a never-list write the script's literals
  hold is refused whatever the flags. A value's
  script that text built at run time continues is also read whole, that text as a name it does not
  declare, as a script's own code is, so a record it chooses by a part of a key or a `sys_id`, or a
  write of a table it computes, is refused as FIX-273 and FIX-159 refuse it there, and the `sys_id`s
  its known text holds go to `before()` (a `--raw` run refuses such a script that holds one).
  The text scan refuses the first read of the parameters in such a run as
  `EXEC-QUERY-SCRIPT` and reads what a `+=` grows with each such text in place of its parts built at
  run time (FIX-156, folding its draft by OD-77 E17-Q1).
- **What the analyzer's model of a script completes but may resolve to the wrong value is one rule,
  `EXEC-UNMODELED`, tier X, for the class** (FIX-152; OD-68 E8-Q7; FIX-292 reads the routes FIX-152
  read as one it cannot tell: below). FIX-112 refuses what the
  analysis cannot complete or resolve; this class completes, and reads a write or a never-list switch
  behind it as data or as no effect: `with`; reflection, `Proxy`, the descriptor and prototype APIs
  and `Object` taken as a value; a copy, a destructuring pattern (a declaration's, an assignment's, a
  parameter's or a default's), an enumeration or a thrown value of what is not the script's own
  data; a getter, a setter or a function given to `JSON.stringify`; a write to a name the script
  does not declare; a write to the global object, a built-in or a
  prototype, through a path or an alias the analyzer follows and under such a name or `prototype` on
  a value it cannot type; the global object or a built-in's prototype handed where the alias model
  does not follow it (FIX-049's routes), a tagged template's substitution included; a prototype
  given a value that is not the script's own, the platform's class helper over a closed or
  catalogued class included; on a `--raw` run, a top-level variable the global object or unseen code
  may rewrite; a value from code the analyzer does not see (each of Java's ways too, FIX-159's one
  set, beside its `EXEC-JAVA`) where it may be a namespace, a class, the global object, `Object` or
  `Reflect`; a member of a platform object that is no record by a name the
  analyzer cannot tell; a switch method's name kept in an array or an object, as an element, a value
  or any key, built of literals in any form the reader below reads, the script's own method of that
  name too, and written into the script's own object, list or `Map` that the script hands on (a
  member's write, a filling method; a container it only writes into, or returns as the run's result,
  hands nothing on), or in `JSON.parse`'s container; a method of a closed catalogue class that the
  platform's API reference does not list.
  Each of the rule's readers takes every operand a
  choice, a logical operator, a comma, an assignment or parentheses may give. Outside a story frame
  such a script runs only with the user's `--allow EXEC-UNMODELED` on a profile that is not
  protected; a protected profile refuses it, and so does an instance that says it is production.
  Where its text, in every decoding the engine applies to it (code, strings and comments, escapes,
  on the text scan wherever they stand as FIX-153 decodes the whole text, joined and folded
  strings, a table or a call matcher's method spelled in parts as the never list
  reads a table argument (a name grown by `+=` too), a `--file`, and what `String.fromCharCode`,
  `String.fromCodePoint`,
  `decodeURIComponent`, `decodeURI`, `unescape`, `JSON.parse` and the platform's documented base64,
  URL and HTML decoders make of a known input, joined, in a variable or in a container), can name a
  target of the never list, it is refused on every profile under that row, whatever the flags. Only
  the script's own text names a target: a value read at run time spells nothing there, so a run-time
  value before a literal that may complete a switch method's name (`x + 'tion'`) is the container
  form, X, and a run-time value grown by `+=` in a script of the class is X. Through a replacement
  that fills the script's own template with such a value, by a callback or by a text, FIX-292 reads
  the template's own text where it stands, as the `+` join does (never-blocked where it spells a
  switch method's name whole, X where it may complete one beside the fill); one by a callback run by
  `.apply` with a list FIX-292 does not read as `.call` is the false block below. One
  reader of the script's own literals per path serves the container form, this test and a decoder's
  input alike: joins in every form (`+`, `+=`, `concat`, a template, a list's `join`, a loop's or a
  callback's sum, `reduce`), lists (an array, `push`, `unshift`, an element written, `Array.from`,
  `Array.of`, a copy, a `Set`, a text's `split`, an own object's keys, values or entries) and iteration
  (a loop over a list's elements, values, entries or keys, `shift` or `pop` off a copy, every array
  callback, its parameters destructured too); where the order is not known, any sequence of the
  elements; past its bounds a value is unread. It folds the language's text methods on a known text
  (a part, a trim, a pad, a repeat, a replacement by a text or by a pattern it runs, one whose
  quantifiers' ranges and groups' alternatives, times the text's length, keep a match from
  backtracking long, a normalization, `String.raw`, a change of case, a match, a method run by
  `.call`), reads `null` and `undefined` in a list's join or text as no text, as the
  language does, and reads the script's own code as a direct call is through these routes: its
  functions' returns (a declaration's, an IIFE's, an object's method, a generator's yields, a
  parameter's default and each call's argument), a function `bind` makes or another returns, a
  callback handed to its own function, a closure, an object its own constructor or class makes (its
  fields, its methods' `this`), an own object's method's `this`, a getter, an async function's value
  by `then` or `await`, a caught value of its own `throw`, a spread into its own function, a
  generator it makes (its object and its steps, wherever the script keeps them) or drives, what it
  keeps in its own object or list and reads back through it, and its writes through `this` or a
  parameter as into the container; a `Map`,
  `Array(…)` and `new Array(…)`, a pattern's source and flags, a function of the language run by
  `.call` or `.apply`, a JSON copy of its own data (its strings are read where the script builds
  them) and a value that reads itself. A value is one it cannot tell where a value read at run time
  or code the analyzer does not see may reach it (a parameter given one, a name inside `with`, such
  code's result), and FIX-292 reads a value the script's own code gives through a route the reader
  does not follow as the script's own text unless such a value may reach it too (below); a text
  method it
  cannot fold is any text of the characters its inputs hold, and one it cannot tell where some of
  those characters may come from a value read at run time (a template a callback fills with a
  record's values, save through `.apply`: below), a number spells digits only (in a base over ten a
  literal number, or a variable that holds only one, exactly, the script's own number it cannot fold
  that base's digits, and one read at run time stays such a value), a character code too short to
  spell a name is an ordinary unknown only where it stands alone (joined, summed or spread, each
  code's characters where the codes are a known list's, else any text), and any other part of the
  script's own text it cannot
  spell is any text. A decoding of the
  script's own text that the analyzer cannot fold (every part of its input the script's own:
  literals, through any of the reader's forms) counts as naming every target, whoever decodes it (a
  decryption and XML parsing too, what a document parsed from such text gives, `String` of it); kept
  in a container it is the container form itself, so it is refused so even as the script's only form.
  One the analyzer cannot
  tell from a value read at run time (a join of the script's text with such a value too) makes no
  form, and counts as naming every target in a script of the class through another form; a value
  read at run time is an ordinary run-time part (what Java gives is not), and outside the class
  such a decoding is an
  ordinary unknown; the text scan reads a string's legacy octal escapes as FIX-141's decoder does.
  The script of a `javascript:` value in a query is judged so too, with the script around it. Both
  paths judge it: the walk, and the text scan for a script that does not parse. Inside a frame FRAME-READ-STRICT
  refuses the class's frame forms too: a callback that is not the script's own function, a field
  or a record used as a value the platform converts by its own code, and a write by a name the
  analyzer cannot tell of a value the script did not make. Scripts that change: a class-word member
  of a value from code the analyzer does not see, read as data, is now refused as the never list's
  class words; a script that writes an undeclared variable or a built-in's prototype needs
  `--allow EXEC-UNMODELED`; a script whose own object has a method named like a switch is refused
  as the switch, and so is one that keeps a switch method's name joined from literals by `concat`, a
  list's `join`, a sum or `reduce` in a container, as its `+` join was, around a `null` too; a script
  that keeps a run-time value before a literal that may complete a switch method's name in a
  container is X, which `--allow EXEC-UNMODELED` lifts (through a replacement that fills its own
  template too, by FIX-292; by a callback run by `.apply` with a list it does not read as `.call`,
  the false block below); a
  script that keeps the script's own text the
  analyzer cannot spell in a container (a counter in base 31 to 36 among them, which a key written in
  base 10 or as a literal avoids, a value its own code
  gives through some routes the reader does not follow, and a value past the reader's bounds: more than
  1,024 joined literals on the text scan, 64 levels deep on the walk) is refused as the never list,
  and so is one that keeps a switch method's name its own code builds through any route the reader
  follows (character codes summed or spread, a bound or returned function, a callback, a closure, a
  constructor's field, an async value, a write through `this` or a parameter); a script of the class whose
  text grows a listed table's or a switch's name by `+=` is refused as the never list, with
  `--allow EXEC-UNMODELED` too; a script of the class that decodes its own text where the analyzer
  cannot fold it,
  or keeps a decoder as a value, is refused as the never list, and so is one that keeps such a
  decoding of its own text in a literal container, handed on or not (in one it writes into, where it
  hands that on): a decryption or an XML parse of a
  literal handed to a script include among them, and a literal the platform's base64 or URL decoder
  rejects (a URL-safe `-` or `_`, a lone `%`), which the analyzer reads as its own text it cannot
  fold (FIX-243 narrows this to a container handed to code the analyzer does not see); a script with
  no form of the class that decodes a value read at run time, or joins one with its own text (a
  template a callback fills with a record's values too), keeps its verdict (see FIX-292 for partial names), save where the walk reads
  a callback that a function of the language gets through `.call` or `.apply` as the script's own
  code, not by what it returns: a replacement run by `.apply` (`String.prototype.replace.apply`,
  `replaceAll`'s or `''.replace.apply`, with a literal list or a variable's; FIX-292 reads one with a
  list it reads as `.call` by its callback's returns), a sum by `reduce` or
  `reduceRight` run by `.call` or `.apply`, and others of the kind (a find by `.apply`, `Array.from`'s
  map by `.call` or by `.apply` with a literal list, a map, a filter or a sort by `.apply` given its
  callback in a variable's list). There a template filled with a record's values, a sum of them or
  such a function's other result, kept in a container, is refused as the never list where it passed
  before, a false block FIX-298 narrows (the lead's call of 01:20, 2026-12-18), which calling the
  function directly (`replace` on the template, `reduce` on the list), or `replace` by `.call`,
  avoids. A frame refuses
  `filter(Boolean)`, `map(Number)`, a field returned
  as a value and `'' + gr.field`. `GlideSession.getCurrentDomainID`, which ai-4-snow's own discovery reads, is a
  catalogued read (FIX-152).
- **A reading the analyzer cannot follow is any text unless a run-time read or unseen code may reach
  it** (FIX-292). FIX-152's reader read a value of the script's own code that it does not follow, on
  some routes, as one it cannot tell, so a switch method's name the script's own text builds through
  them made no container form, on one path or both. Now one test per path says where a value read at
  run time or code the analyzer does not see may reach a value: on the walk a predicate over the
  parsed script (objects that may alias read as one class, an object handed to such code exposed with
  all it holds), on the text scan its own reader of the script's names. Its inputs are a platform's
  or such code's value (a global outside the language's, Java's ways among them, a call's result, a
  member), the clock and chance, code run from a text, a name the script does not declare read
  before it is written, a parameter or `this` of a function such code may run (one handed to it, or
  one no code of the script's runs), a name inside `with`, and a value caught from a block that runs
  such code. Where none of them reaches a value, any value of the script's own code that the reader
  does not follow is the script's own text, any text where it cannot spell it: through an own
  function's `arguments` (read as the list its calls give, and the `this` of a function run as one
  of its elements) or rest parameter, a tag's strings, an entry's pair, a member of a prototype the
  script makes, `super`, a method of the language run by `.call` or `Reflect.apply` on its own
  value, a caught value or an error's message its own function throws, a function an own function
  returns in a list, `this` given by `.call` or `.bind`, a destructured part, a conversion method
  under a symbol, a character code joined with a number, and a write through an alias, an own
  function's parameter, an element callback's list or a list given to a callback as its element,
  each read as a fill of the original container; a write whose target the reader does not resolve
  counts as handed on, and so does a container handed to a method of code the analyzer does not see,
  or of the script's own object, named like a list's or a text's. Where such a value and the
  script's own values may both reach a value, it is either: one the reader cannot tell, or any of
  the script's own values that reach it, as the reader reads each (the lead's call of 05:02,
  2026-12-18). So a value read at run time in the same object, or in another call of the same
  function, leaves the script's own text its form: never-blocked where it alone spells a switch
  method's whole name, X where the name is whole only with the run-time part, and no form only where
  none of the script's own text reaches the value. A list first written with numbers holds text once
  any is put or written into it, and a member of the script's own object named like a list's length
  is no number. A replacement the reader cannot fold by a pattern it can is folded with a hole where
  each match goes, read as the template's own text with the replacement's value in each hole (a
  callback's returns, a function given by its name or as a choice of the script's own): a literal
  that alone spells a switch method's whole name stays the script's own text whatever a value read
  at run time fills or joins beside it, so kept in a container handed on such a template is
  never-blocked, on both paths, as its `+` join is, and one that is whole only with its run-time part
  is X, which `--allow EXEC-UNMODELED` lifts (the lead's call of 00:25, 2026-12-18). So is a
  replacement run by `.call`, by the language's method kept in a variable, or by `.apply` (folded
  into FIX-292 by OD-77 E17-Q1, the lane lead's call of 03:30, 2026-12-18): `.apply` with a literal
  list, or a variable's that holds only one and is named only there, is read as `.call` with its
  elements; with any other list it fails closed, giving the template's text as it stands, a value
  the analyzer cannot tell or any word of the template beside what a match leaves. And so, folded by
  the same call, is a text operation the reader cannot fold on such a value (a trim, a slice, a pad,
  a conversion to text, a split joined by a run-time separator, a replacement in a text the platform
  gives): it keeps each run of a switch method's name its inputs' own text holds, with any text
  around it. A URL's encoding or decoding, `escape` and `unescape`, JSON's text of a value and its
  parse, and HTML's unescape are read part by part (round 3, a fold with a hole): each known text of
  the script's own is encoded or decoded where it stands, so an escape of its own spells the letter
  it makes (`%73et…`, `\u0073et…`, `&#115;et…`), and a run is open only on a side where a part
  beside it, or an escape cut by its edge, stands, so a word its own text bounds (`"date"` in a JSON
  text, `Set ` before a value) is no part of a switch method's name; a base64 decoder keeps a switch
  method's whole name that a known text of the script's own spells decoded alone, at any offset a
  part before it may leave, beside a value read at run time. The reader carries the script's
  own text through every derivation it does not fold, not a list of them (round 3, the lead's call of
  05:02 through every derivation): a decoding reads each alternative of its input apart, so the
  script's own parts one way through its choices decode as the script's own text (exactly, or as any
  text where the decoder cannot fold them) beside a value read at run time another way gives, while an
  alternative that holds such a value stays one the reader cannot tell (FIX-152's ruling); a call of a
  function the reader does not follow (a method it cannot resolve, a parameter's, a member's, code the
  analyzer does not see) keeps each run of a switch method's name its receiver and arguments hold, a
  platform object's or a platform global's method aside, whose value is read at run time; a method of
  the language the reader does not fold keeps them too; the language's method kept in the script's own
  object or list (a member written later too) or returned by its own function is read as that method,
  and so is `Function.prototype.call` or `.apply` run by `.call` or `.apply`; `Array.from` of a text
  reads it as `split('')` does; a function the script's list holds, run as its element or its method,
  has that list as its `this`; and what an object literal's methods write on `this` are its members,
  an append any number of times after what the object holds. On the text scan a name the scan
  reads as no text of the script's own keeps, beside a value read at run time, the runs of a switch
  method's name the script's literals hold where its value may come from (its writes and the script's
  own code they run, what its uses put into it, a member's append too, what the calls of the function
  whose parameter, `arguments` or `this` it is give, the script's own functions and objects it is
  handed to and the arguments those calls give besides, a loop or a callback given it or the list a
  callback's method runs over, a caught value's `try` block and the own code it runs, what the callers
  of an own function that returns it do with that call's value), any number of them in any order, and
  the text test reads them as the script's own text. Where the join reader cannot read a part of a
  value kept in a container and the scan proves no value read at run time there (a platform object's
  read, a run's parameter), the value keeps the same runs of the literals the join reader does not read
  in it (a call's arguments, a list's or an object's inside, a group or a literal a method is read off),
  of the places its names may get their values from and of the script's own code it runs or hands on,
  with what a decoder in that code gives (the scan's default, fail closed); a decoding whose input the
  script's own text may reach through such a place keeps the script's own decoding beside the run-time
  one; a member's name is no keyword (`lib.with(l)` hands `l` on); and a value the scan proves read at
  run time as a whole is one a run-time read alone reaches, the chain the call ends the whole text. The
  predicate and the readings stay linear in the script: one variable joins a call's many arguments, a
  replacement's callbacks, a list's numbers and a function's throws are each read once, the scan
  reads each name of the values it asks about once for whether a part it cannot read is in them, and
  every set has a named bound past which it fails closed (the scan's reading of what the script's own
  text may give values inside one another, 4,194,304 characters in all; the stores of a container
  into other variables it follows, 256 inside one another). Scripts that change: a
  script that keeps in a container a switch
  method's name its own text builds through the routes above is refused as the never list, on both
  paths, where the reader reads the route or fails closed on it (the walk keeps an alternative that
  holds a value read at run time one it cannot tell, FIX-152's ruling); one that keeps such a template
  filled with a record's value or by the script's own callback is refused so too, and so is one that
  keeps a switch method's whole name its own escapes, or its own base64 decoded alone, spell beside a
  value read at run time, decoded;
  a template filled with a record's value beside a name's part, a
  run-time value beside a name's last letters on these routes, or pushed through a member kept by
  another variable before them, is X; character codes run by `.apply` from a literal list or one
  variable's list and a configuration's list kept by another variable are read exactly on the walk
  where they were refused before, and so, on both paths, is an own template a callback fills from
  the script's own object where a placeholder names a member the object does not hold, and a
  template a replacement run by `.apply` fills with a record's values from a list read as `.call`
  (FIX-152's false block, which FIX-298 narrows for the other routes). On the text scan a part a
  destructuring declaration takes holds a part of its value, and the halves of a name read through
  it, or through a conversion method under a symbol, are never-blocked beside a value read at run
  time too, where they were X; a value read at run time given to a function an own function returns
  in a list is read as the script's own text by the scan's text test, so such a script is
  never-blocked there where the walk gives X (SECURITY.md, Analyzer limits). It adds these false
  blocks too, none in the developer negative corpus (SECURITY.md, Analyzer limits): on the text scan a
  decoding that the script's own text and a value read at run time may both reach through a name is
  refused as the never list, where the walk reads it as one it cannot tell (a script the walk reads,
  with no Rhino-only syntax, avoids it); on the text scan an ordinary message whose words spell a
  switch method's name in parts (`'Set the current application: '`, `'Current update set: '`) joined
  with a value read at run time and kept in a container handed to code the analyzer does not see, in a
  script of the class, is refused as the never list (the script read by the walk, or the message kept
  out of such a container, avoids it), while a decoded prefix that requires a run-time
  part to complete a switch name gives X on both paths. A complete name in the script's own
  decoded text triggers the never list. Ordinary delimited JSON fields alone make no form. And text that
  holds a run of a switch method's name given with a value read at run time to a function the
  analyzer does not follow, its result kept in a container handed on, gets the class's X where it
  passed before, and so, on the text scan, does such a label JSON or a URL encodes.
- The never list (version 9) refuses the Users table's MFA field by the platform's spelling
  `multi_factor` too, and on the tables that extend `sys_user`, which inherit the field, as
  `NEVER-CONTROL` on every profile under every flag, inside a story frame too (FIX-287). With the
  run's knowledge of the instance's tables, an insert or update of a table that extends `sys_user`
  (the CSM contact table, say) that sets a field whose name holds `mfa`, `multifactor` or
  `multi_factor`, or a field the analyzer cannot name, is refused as one of `sys_user` is, and so is
  its drop. Without that knowledge, or for a table it does not hold (or not its parents up to a
  root) or the analyzer cannot resolve, any table may extend `sys_user`: an insert, update or drop
  of it in a script that sets a field whose name holds one of the parts is refused, and so is one
  that sets a field the analyzer cannot name (a name it cannot read, an object it cannot read whole,
  a `--file`'s name) in a script whose names or strings, or a `--file`, hold one of the parts; such
  a field in a script without one is not. The one text not read for the parts is a table's name
  spelled in string literals as the first argument of a platform record class (`GlideRecord`,
  `GlideQuery`, `TableUtils` and the like) or of `A4S.table` or `A4S.count`; the argument of a
  script's own class or of one it may put in a platform class's place, and anything assigned or
  called inside a table argument, is read. A table the knowledge holds outside that hierarchy keeps
  its verdict, and so do other fields, deletes and reads. Before, `--write` sent such a write of a
  table other than `sys_user`. In a script only the text scan judges, any insert or update of a
  table whose hierarchy the run does not know is refused where the script's text or a `--file` holds
  one of the parts outside such a table's name (a name in the code read with its camel-case words
  apart, so `systemFault` holds no `mfa`), and, with the knowledge, of a table that extends
  `sys_user`. `before()` gets a target's ancestors where the knowledge holds its table and they
  decide the row, and refuses as the analyzer does. A knowledge build now keeps a parent it does not
  hold named by its `sys_id`, rather than as no parent, so a table whose parents a partial build
  lacks counts as one whose hierarchy the run does not know; a build from before shows it as a root
  until `ai-4-snow discover` builds the instance's knowledge again. A table matcher of the list may
  now take the tables that extend its own, `extensions`, which the loader refuses unless it is true
  or false, and, when true, on a matcher without `fieldsContaining`, with `except` or with a prefix
  pattern.
- A write of a table of a control's named records (`NEVER-CONTROL`: Scripting Governance's group,
  role, data type ACLs and jobs, the MFA exemption's group, and the memberships, grants and triggers
  that join them) and a run of a scheduled job are refused on every profile whatever the flags
  unless the script chooses their records in one of a short, closed list of forms, by a literal or a
  `--file`'s key (the lead's call of 01:55, 2026-12-18): a GlideRecord or GlideRecordSecure declared
  once as `new GlideRecord('<table>')`, chosen by one `get`, `addQuery` (`=`) or `addEncodedQuery`
  of `=` terms on a key of its table (its `sys_id`, or its one other key: a group's or a role's
  name, a membership's `group`; a group's grant, a containment, an ACL's role and a trigger, whose
  rows join two keys, only by their `sys_id`, named, or an encoded query on both), given as a non-blank
  string literal or by `A4S.params.<name>` of a `--file` the run gives, whose text is neither blank
  nor a `javascript:` value, and written straight after in the same block (one record's write after
  a `get`), or straight inside `if (g.get(…))`, or after `g.query();` inside `if (g.next())` or
  `while (g.next())`; a GlideMultipleUpdate or GlideMultipleDelete the same way, run by
  `execute()`; a record only filled in and inserted; and a job run whose record is so chosen. Newly
  refused, as such a write may pick a named record by a way the analyzer cannot read: any other
  form, among them a GlideQuery, a record the wrapper's `A4S.table` makes, a key held in a variable
  or taken from another record's `sys_id`, a list of keys, a second filter, a dot-walk
  (`group.name`), a join's row chosen by one of its keys, a multiple write after a `get`, a write
  under a condition or in another block than its choice, a record handed to code or used in a
  closure, a method the list does not name (`setLimit`), a script that sets a member by a name the
  list relies on or names `this` at its top level, a write the analyzer cannot tie to a table in a
  script that names one of those tables, a key read at run time (a `--file`'s parameter the run does
  not give, a member of one, a blank or `javascript:` one among them), a part of a key
  (`STARTSWITH`, `ENDSWITH`, `LIKE`, `CONTAINS`, a pattern, a range, a not-null filter, a text
  search, in any case; FIX-286 will let a value that can match no named record pass), a filter,
  load or field set the analyzer reads no call of, and in a script the analyzer cannot parse every
  such write and job run (make it parse). To write such a record, choose it in a listed form
  (SECURITY.md lists them; widening the list is FIX-304). It holds at the
  analyzer and its text scan, in a `javascript:` value's script, and in a story frame. By a
  `sys_id` the run checks it: the analysis hands `before()` the `sys_id`s the script, its values'
  scripts and its `--file` texts may hold (at most 64), and `before()` reads them with the run's own
  reads and refuses a named record's, and a run where a read fails; a `--raw` run, which posts no
  `before()`, is refused where such a script holds one. A write of another record in a listed form,
  reads of those tables and writes of other tables keep their rules (`WRITE-SECURITY-TABLE`;
  FIX-273, its draft `control-records-unpinned` folded in by the lead's call of 19:30).
- The person's commands `story frame`, `story approve` and `approval-key` exit 64, with nothing
  sent, unless the binary was invoked by its exact name `ai-4-snow` (or as its own
  `build/bin.js`, which the Windows shims and `node build/bin.js` run) and outside a package
  runner. Refused: `AI-4-SNOW story approve S1` and `ai-4-ſnow …`, which a case-insensitive file
  system runs as the binary where the command is a link to it, as npm installs it on macOS and
  Linux (a shim that starts node itself, such as pnpm's, hides the name typed: SECURITY.md lists
  the gaps), and `npx ai-4-snow approval-key init`, `npm exec`, `pnpm dlx`, `yarn dlx`, `bunx` or
  a script one of them runs (`npm run`, `npm test`: the person's commands run from a terminal by
  their name), by the variables they set as configured by default. Every other
  command, and `--help`, runs as before. Before, these forms reached the person's commands past a
  recipe's deny of `ai-4-snow story approve` (FIX-085).
- The person's commands also exit 64 when `node --run` runs them as a `package.json` script:
  `NODE_RUN_SCRIPT_NAME`, which `node --run` sets, refuses them as a package runner's variables do,
  with the same message. Every other command runs as before. Before, `node --run` reached them,
  as it sets none of npm's variables (FIX-288).
- The never list (version 8) refuses an insert or update of a user (`sys_user`) that sets a field
  whose name holds `mfa` or `multifactor`, in any case, or a field the analyzer cannot name (a name
  read at run time, a method chosen at run time, the record handed to code it does not see), as
  `NEVER-CONTROL`, on every profile under every flag, inside a story frame too: the Users table's
  MFA field, whose element name the documentation does not give, fails closed by that part of its
  name until FIX-187's run on an instance names it (FIX-274). Before, `--write` with
  `--allow WRITE-SECURITY-TABLE` sent it. Other writes of `sys_user`, its deletes included, and
  its reads keep their verdicts, but in a script only the text scan judges, which cannot tell the
  fields a write sets: there any insert or update in a script that names `sys_user` is refused, as
  an update in one that names `sys_dictionary` is. A `TableUtils` drop of `sys_user` is refused
  as every write of it (FIX-154), `before()` refuses a write target that sets such a field, and the
  frame's validator a frame that names the table. A table matcher of the list may now be narrowed
  by parts of a field's name, `fieldsContaining`, which the loader refuses when empty, not a list
  of lower-case strings, or on a matcher without `tables`.
- A write in the script of a `javascript:` value in a query, which the instance runs when the query
  runs, is refused whatever the flags (`WRITE-UNRESOLVED-TABLE` with `resolve: "none"`, the frame's
  row in a story frame) where the script, or another such value's script of it, may change the
  global object or a platform global first: a member of what may be the global object or of a
  platform global written (a prototype's too), a name the script does not declare assigned (with
  `--raw`, and in another such value's script, any top-level name given a value), the global object
  or a platform global handed on, a writer of members or code from a string run, or a `with`. The
  value's script may then read a name the script rebound, so the analyzer cannot tell which table
  its write changes; before, `--allow EXEC-QUERY-SCRIPT` sent it. What the value's own script does
  to the global object stays its own walk's, as a script's own does. The refusal names the first
  such change by its line and an excerpt, and `next` names no flag, only the fixes: leave the global
  object and the platform's globals as they are, or make the write in the script itself (FIX-265).
- The never list (version 7) refuses more of what turns its controls off, on every profile under
  every flag (FIX-154). `NEVER-CONTROL` now refuses a write of a control's named records in tables
  that also hold ordinary data: a group, a membership, a role grant or containment, an ACL or its
  role, a scheduled job or its trigger, and a run of a scheduled job (`gs.executeNow`; in a script
  only the text scan judges, `executeNow` named anywhere), in a script whose strings or `--file`
  texts name a documented record of Scripting Governance (the Conditional Script Writer group and
  its jobs, `snc_required_script_writer_permission`, the Disable and Enable Scripting Governance
  scripts, the data type ACLs `*.[…]`) or of MFA's exemptions (the MFA Exempted User Group, its
  roles and their containment); the tables' other records keep their own rules. It refuses any write of the tables of the MFA, adaptive
  authentication, dictionary attribute and field encryption families the documentation does not name
  (`multi_factor*`, `sys_mfa*`, `sys_auth_*`, `sys_schema_attribute*`, `sys_dictionary*`,
  `sys_encryption*`, `sys_kmf*`, …), failing closed, but their documented tables of other data
  (`sys_dictionary`, `sys_schema_attribute`, `sys_auth_profile*`, `sys_auth_scope*`), and the
  properties of audit's engine (`glide.db.audit*`, `glide.audit*`), of MFA (`glide.multifactor*`,
  `glide.authenticate.mfa*`, `glide.auth.mfa*`, `glide.webauthn*`) and adaptive authentication's
  switch (`glide.authenticate.auth.policy*`). A `TableUtils` drop of a listed table is refused as
  every write of it, `sys_properties`, `sys_user_preference` and the named records' tables
  included, also in a script only the text scan judges; `dropTableAndExtensions()` also as a drop
  of each listed table that extends its table (the knowledge's hierarchy; without it, every listed
  table but under a customer's own table); a drop method the API page does not list as a drop of
  its `TableUtils`'s table and of each table an argument names, with their extensions; and a drop
  whose table the analyzer cannot resolve, or may misread as it may a record's (a `TableUtils` or a
  table name the global object, a `with`, a parameter or a pattern may change, a drop destructured
  or by a method named at run time), is FIX-159's write on such a table, `WRITE-UNRESOLVED-TABLE`
  refused whatever the flags unless the run's parameters name it (`new TableUtils(A4S.params.t)`
  with a `--file`, which waits for `--allow WRITE-UNRESOLVED-TABLE` beside `--allow WRITE-SCHEMA`),
  as a GlideRecord write of the same table is; before, every drop was
  `WRITE-SCHEMA`, which `--allow WRITE-SCHEMA` sent on a profile that is not protected. A write or
  a drop on a table it computes, in the script of a `javascript:` value in a query, which the
  instance runs when the query runs, is FIX-159's refusal too, outside a story frame as well as
  inside: `--allow EXEC-QUERY-SCRIPT` lifts B-018's finding only, and no `--file` names the table
  there; before, that allow sent it outside a frame. A
  preference record write whose table only a `--file` names as `sys_user_preference` is now
  `WRITE-UPDATESET-SWITCH`, as a listed table named in a file is a row's (FIX-064). A drop's table
  built in parts (its argument or its `TableUtils`'s constructor's, `'sys_aud' + s`) counts where
  the parts may spell a listed table, as a record's does (FIX-065). In a script only the text scan
  judges, `executeNow` named where the scan reads no call of it (taken into a variable, handed to
  `forEach`, a bare name inside `with`, a key) is a run of a scheduled job with `EXEC-ASYNC-JOB`:
  an ordinary run reached so now needs `--allow EXEC-ASYNC-JOB`, as a direct call does, where
  `--write --force` sent it, and a protected profile refuses it (`failure: "protected"`). A word
  only TableUtils's `drop*` row matches (`menu.dropdown('toggle')`), on a value the analyzer cannot
  type in a script that never names `TableUtils`, stays `WRITE-SCHEMA` on both paths.
  `before()` refuses a drop of a listed table and a family's table; the frame's validator refuses
  a family's table.
- With knowledge, a write over a condition the KB rules cannot check is refused (exit 3, nothing
  sent) wherever the run is in write mode, not only with `--write`. A write that `--allow` runs
  without `--write` (`gr[m]()` under `EXEC-DYNAMIC-MEMBER`, `eval()` under `EXEC-DYNAMIC`) over a
  table or field the knowledge lacks ran with a warning and no rollback; its `KB-UNKNOWN-*` and the
  certain KB findings now refuse it as with `--write`, and what lowers them there (`--force`, a
  comment, stale knowledge) lowers them alike, the run then checking the names before the
  script's first line. The tables of `GlideMultipleUpdate` and `GlideMultipleDelete` made with
  `new` (by the class's name, through `global.` or through one variable set to the class) and of
  `GlideQuery.parse` are checked as a GlideRecord's (`KB-UNKNOWN-TABLE`, asserted), and their
  conditions, an update's values, the keys of an object GlideQuery writes in place and the fields
  `applyEncodedQuery` sets as its fields (a label there is refused, with or without knowledge); a
  class called without `new`, used as a tag, built by `Reflect.construct`, held in an object or
  returned by a function is not followed, as SECURITY.md lists. On a
  query the script writes in bulk or row by row, a condition whose field the analyzer cannot read
  (a name from `A4S.params`, a helper's parameter, an array's element, a call), or that is on a
  record whose table it cannot tell (a table from `A4S.params`, a record handed to a function), is
  `KB-UNREAD-CONDITION`, which nothing lowers, as the platform ignores a condition on a field the
  table does not have; a label or a misspelt name in an alternative (`addOrCondition`,
  `addCondition`), through `.call` or on a record handed to a function is reported there, though a
  `query` or `_query` on a record handed to a function is judged only with three arguments and an
  operator that negates, as SECURITY.md lists. On a record of the wrapper's `table` helper taken or
  in doubt (FIX-142), a condition the KB rules do not check on its literal tables (an alternative,
  `.call`, a field the analyzer cannot read) is refused so too, as the condition reader cannot tell
  its table, and so is a condition of one in a form FIX-142 does not follow, except a `query()` or
  `_query()` without three arguments and an operator that negates, and a null condition (FIX-198).
  Reads and writes of one row keep their verdict (FIX-155); FIX-198, above, judges the forms this
  entry leaves out.
- On an instance that says it is production the class in force is at least `confidential`, also where
  a person confirmed a lower class, `synthetic` included (OD-46): `--out` outside the store is
  refused, a spill never goes into the working folder, and the step up runs as any raise does, so what
  the lower class kept is removed. A run, a `probe --capabilities` or a `discover` that the wrapper
  refuses as production now records the flag with the identity its answer reported, which no run
  there did before, so the floor applies from
  the next command, whose raise keeps `live.json` (identity and production answer only), so `run
--raw` still refuses as `production`; `add` over the record an earlier profile of the name left
  keeps it, shown and confirmed at a terminal. The confirmation still spares the warning at each run,
  and `class` shows the confirmed class and the class in force. The confirmed instance's own run that
  reads `false` lets the confirmed class count again, another instance's answer never does, and a
  later `true` raises it again, unconfirmed. Until now a lower class a person confirmed there stayed
  in force (B-959's behaviour, reversed) (FIX-263).
- At a terminal, `add` over a class record that cannot be read shows it as not usable before the
  class question, as `class --lower` does, and replaces it only once the person types the profile's
  name, which `class --lower` asks too: until then its fail-closed `confidential` stays in force, with
  anything it held, such as a production flag, a suspected clone or an open raise. A lower class
  confirmed so runs the sweep a lowering runs, at the next asking command. Over a record that holds a
  suspected clone, `add` at a terminal shows it and asks for the name too, and the confirmation ends
  it as `class --lower` does: the marks the clone reported, of the answer that raised the suspicion,
  become the confirmed ones, so any other instance is a suspected clone again. Without a terminal,
  `add` keeps a suspected clone with its marks, as it keeps the production flags, so `class --lower`
  shows it later, and its warning names what keeps the class `confidential` (a suspected clone, the
  production flag, a record that cannot be read) instead of a confirmed class the record does not
  hold. At a terminal `add` changes nothing when the record it showed changed before it was written.
  Until now it overwrote such a record without a word, dropping the suspected clone and its marks,
  and a `synthetic` answer then swept nothing (FIX-270).
- `META-HIDDEN-CHAR` refuses where the instance's script engine reads as code what the analyzer
  reads as text or a comment. A character above U+FFFF where the engine reads it otherwise than it
  shows: in code and in comments, one whose low 16 bits are one of its characters or a space
  separator, as the engine tests such a code point there by those 16 bits, so a cuneiform sign or a
  CJK ideograph can act as a zero-width space, which it drops, or as white space between tokens, and
  the code that runs differs from the code the analyzer reads; between a block comment's `*` and `/`
  it ends the comment for the engine, so code the analyzer reads as a comment runs. Code is all but a
  string literal and a template's text, as the parse reads the script; a regular expression literal
  and a template's substitutions are code, and inside a string's escape, whose every character the
  engine reads with that test, such a character is refused too: between a backslash and a quote the
  engine drops it and reads the quote as escaped, so its string runs on and what the analyzer reads
  as the next string literal runs as code. In a tagged template's text, `String.raw`'s included,
  every character above U+FFFF is refused, an emoji too: the tag gets the raw text with each such
  character cut to its low 16 bits, so they can spell a table's name or code the analyzer reads as
  other text. The script of a `javascript:` value, which the instance runs when the query runs, gets
  the script's own rules with its string's escapes decoded: a hidden character is refused anywhere
  in it though the string spells it as an escape, such a character above U+FFFF by where it stands,
  and a script that holds one is no allow-listed call. Where the script does not parse, the text
  scan cannot tell code from a string or a template as the engine does, so such an alias is refused
  wherever it stands and every other character above U+FFFF after a backtick. A string's text and an
  untagged template's text keep it, so it passes there, and the output, the `--file` warning and a
  reason's cleaning keep it as it is; one in a comment and a tagged template with an emoji are
  refused though nothing hides. An HTML-like comment the engine reads otherwise is refused too: a
  `-->` after a comment on its line, which the analyzer reads as a comment to the line's end and the
  engine as `--` and `>` before code that runs, and, where the script does not parse, a `<!--` and a
  `-->` after only white space and comment text in the text scan's code, which reads neither as a
  comment; `while (n-->0)` passes. And a `javascript:` value's script the never list reads is
  refused in a script whose string literal holds a line continuation, whose line break the engine
  may keep in the value where the analyzer drops it; not observed on an instance, it is refused
  until it is (FIX-208).
- The journal's text on disk is masked again by the current masking: the sweep before every history
  read or write rewrites, once for each masking version, a journal whose marker names an older masking
  (or none), with the script, the reason, the ticket, the waiver, the messages, the outcome's failure
  (a 0.1 line's in its result) and a suppression's reason masked as `history show` reads them, so a
  value an older masking let through no longer stays on disk, readable by any process of the user. The
  marker keeps its time and names the masking (`mask`), and is the authority: a journal it names the
  current masking for is not masked again. A line this CLI writes holds its messages and failure as
  `history show` reads them from the first write. Until the next masking version a line an older CLI
  appends keeps its text, which `history show` masks when it prints it, and it prints the same text, a
  script masked again naming the masking (`scriptMasked`, `maskVersion`); a full disk leaves the file
  as it was and the command says so (FIX-250).
- The history sweep masks every free-text string of a journal line again, at any depth, as `history
show` reads it: a flag's note, a string an older CLI or an edit nested under any other member's name,
  a list of them, and the whole value of a member whose name names a secret; a value nested more than 64
  levels deep becomes its marker when it holds any text. A string under a name the CLI writes in a fixed
  form (an id, a time, a code, a fingerprint), at any depth, and the members' names keep their text on
  disk, which `history show` reads as a log line when it prints it; no CLI writes free text there. A
  line this CLI writes holds the same from its first write. The scrub is now version 4, so a journal the previous scrub marked, also at
  the current masking, is swept once more; a line without such text stays byte for byte, and `history
show` prints the same text. Until now a string nested deeper than the members FIX-250 listed kept its
  text on disk, readable by any process of the user (FIX-272).
- A write on a table the run's parameters do not name is refused whatever the allow, on every
  profile (OD-75 E15-Q6). Before, `--write --allow WRITE-UNRESOLVED-TABLE` sent a write on a table the
  analyzer could not resolve to a literal name on a profile that is not protected: a name read from a
  property, joined, decoded from character codes, an object key, spelled in part, read back from an
  error's message or an element's name, a function's parameter, a record that a function returned or
  `getRefRecord()` gave, a write method taken without a call; so a never-list table named at run time
  was sent once allowed. Only a table the parameters name keeps that consent: `A4S.params.<name>` of
  a `--file`, whose text the never list reads (FIX-064), directly or through a plain variable whose
  every assignment is that, optionally with `.trim()`, on a record created on it, in a script that
  cannot change what the parameters or `.trim()` give: it writes nothing below `A4S`, calls no member
  of `A4S.params` and none of `A4S` but the wrapper's own, uses no top-level `arguments`, defines,
  copies or sets no members, and has no `with` or direct `eval`, and for `.trim()` writes no member
  named `trim` and reaches no prototype. The never list's trust of the parameters (FIX-110) is the
  same test now, on the text scan as far as the text tells, so a class-word member of `A4S.params`
  in such a script counts as class use. For `.trim()` the script also may run no code from a string
  the analyzer does not read: none of `EXEC-DYNAMIC`, `EXEC-JAVA` or `EXEC-QUERY-SCRIPT` may report
  in it, and earlier still it names no global or method of those rules (an evaluator, one of Java's
  ways, a script include loaded by a computed name) as a variable, a member or a key, and holds no
  query's script value (`javascript:`, or a piece of six letters or more) in a string, an argument
  the analyzer folds or a `--file`'s text. `next` still asks for the read-only count first. Every
  other such write (a write method taken without a call too, unless it is run at once by `.call`,
  `.apply` or `.bind` on a record created on such a table), and every record write the text scan
  cannot tie in a script only it judges, is refused with `resolve: "none"` and no `unlock`, and
  `next` names no flag, only the two fixes: create the record on a table named as a literal and
  write it where it is created or hand it to the script's own function by a plain call of its own
  name, which the analyzer follows where the script enters the function no other way, or pass the
  table's name as a `--file`; for a record a function of the script is given as a parameter, the
  finding's fix says the same. Such a held finding is listed apart from an approvable one with the
  same message. A protected profile and a story frame refuse these writes as before (FIX-159).
- Java reached through Rhino's other ways is `EXEC-JAVA`, as through `Packages`: the packages `org`,
  `com`, `edu` and `net` (any member under one, beside `java` and `javax`), the top-level `getClass`,
  `JavaAdapter`, `importClass` and `importPackage`, and a member's `getClass`, through which a Java
  object hands out its class (`getClassLoader().loadClass`, `getMethod(…).invoke`, `newInstance`, a
  field), where only `.forName` on it counted. Before, a script got only `CORR-UNDEFINED-VAR` for
  the four packages and the top-level `getClass` (a warning, or a block `--force` lowered where the
  script also writes) and nothing for the others; now it needs `--allow EXEC-JAVA` like any Java
  access, on both paths and with `--raw`, and a protected profile refuses it. One set of these names
  (`src/analyzer/java-roots.ts`) is read by the code's lists (the class-word rule's namespace roots,
  a query script's and the text scan's code the analyzer does not read, the trust of `.trim()` on a
  table the parameters name, a story frame's refusals), and a test pins that the catalogue and the
  server globals name the same set. The names past `Packages`, `java`, `javax` and `JavaImporter`
  are standard Rhino, not yet observed on the platform (`verified: false`) (FIX-159).
- Two profiles whose hosts differ but map to one instance key (`dev.example.com` and
  `dev-example.com`, `https://[2001:db8::1]` and `https://[2001:db8:1::]`) no longer share its
  history, state and approval keys: `add` refuses the second, naming both, and a pair written by hand
  makes every command exit 64 (`config`), naming both, before it reads or writes a store. A profiles
  folder that exists but cannot be listed is refused the same way by every command but `doctor`,
  which reports it. `add` now writes a host without a dot (a custom domain such as
  `https://intranet`, an IPv6 address) with its `https://`, so every command reads it back as that
  host: it wrote `intranet`, which every command read as `intranet` under service-now.com, another
  instance, where the first `probe` or `run` sent the password. A profile is exactly a file named
  `<name>.env` in the profiles folder: another file that the file system opens by that path
  (`b.ENV`, or a name with a Kelvin sign as `K.env`) is no profile, and `-i b` is refused with the
  hint to rename it; a name that differs from its file's only by case (`-i DEV` for `dev.env`) is
  refused on macOS and Windows too, as it was on Linux, with the hint to the profile's name. A
  profile with `SN_CUSTOM_DOMAIN=true` whose `SN_INSTANCE` has neither a dot nor a scheme, which an
  older `add --custom-domain` wrote for a host without a dot, is refused by every command but
  `doctor`, which reports it, with the hint to write the host's full URL into `SN_INSTANCE`
  (`SN_INSTANCE=https://intranet`); `add --host intranet --custom-domain` is refused the same way
  (FIX-245).
- A record the analyzer cannot be sure of (one a template's tag gives, or one that `table` gives
  through a variable that holds `A4S`, declared or not) counts as a value of no known type for the
  namespace rule and the never list's checks of a field set: a member of it whose name says it runs
  tests, in a script that names `sn_atf`, is `EXEC-ATF`, which a protected profile refuses whatever
  the flags, and a method named at run time on it may set a field the never list guards (FIX-200).
- A refusal by the wrapper's check on any page ends a `discover` in every mode, whatever the dataset (FIX-319): no
  further script, nothing published, the current build kept, exit 3 `precondition` with its kind. A page refused as
  production deletes the staged rows and refuses the next `run --raw`; after any other kind `--resume` continues. Before,
  an optional dataset refused so was skipped and the build published without it, and `--raw` went by an older `false`.
  A refusal of the info script by a kind other than production exits 3 too, no longer 2 `extract`.
- A `discover` drops the `false` that its host's `live.json` record holds for `run --raw` right after its first read of
  the instance, unless that read shows the same instance: the same `instance_id` on both sides and no other
  `instance_name`. So after a clone or a reset on the same host, whether the discover then publishes, stops at the
  clone, fails or is still reading, `run --raw` is refused with zero requests (`production-unknown`) until a wrapped run
  reads the flag on the new instance. A `true` stays. Where the instance reports no `instance_id`, each discover drops
  the `false`, and the next `--raw` waits for a wrapped run. Before, the earlier instance's `false` stayed after a
  publish, a failed discover and a clone stop before the first build, and while a discover read; where the clone raised
  no class, `--raw` went by it. An unknown read that a busy lock left as a mark (FIX-211) no longer makes the host's
  older record look newer than a build discovered after it, which had `kb` and `run --kb` refuse that build as stale
  (FIX-221).
- The wrapper's table helper is no longer trusted where the script may not be calling the wrapper's
  own: where it shows a way to replace a helper, hands `A4S` or its value to code the analyzer does
  not see, or re-points the `GlideRecord` the helper makes its record with, `A4S.table(…)` and
  `new A4S.table(…)` on `A4S` itself give their record or anything, as through an alias, and so
  does every helper call with `--raw`, where no wrapper runs. The never list and the write rules
  refuse what such a value may do: a listed property set through it, a listed table's records
  deleted, an access field written or evidence purged through a record of another table, an
  impersonation, a member read under a name at run time where the wrapper runs; before, they judged only the table the
  call names, so these passed. A property row written through such a record is refused as one the
  analyzer cannot tell from a listed property's. The rules that only add findings (the performance,
  knowledge and correctness rules) still judge the record, as the record or anything FIX-142 gives
  a doubted form: no check of it vouches for anything (`isValid()` exempts no table from
  `KB-UNKNOWN-TABLE`, a limit makes no loop's reads few), and `A4S.count` there reads no
  `sys_properties` in place. There, a record of a field-narrowed
  table handed to `A4S.mustUpdate` or `A4S.mustInsert` counts as handed to code the analyzer does
  not see, and those helpers' writes may be on any table. In a script that does not parse, the
  text scan reads the call of a member named `table` or `count` on any receiver, and `A4S` by how
  the script uses it: `A4S.table(…)` called where it is named (by `?.` too, as a tag, or under a
  name written with escapes) names its record's table, and a read or call of another member the
  wrapper defines hands nothing out. Any other use of `A4S` (as a value or by a bracket key, a
  member written or one the wrapper does not define, which gets `A4S` as its `this` from the script
  or the object prototype, `table` or `count` not called where it is named, the word in a string,
  the script's own `arguments`, a built-in prototype written, text the scan may misread around a
  slash or in an XML literal, and with `--raw` the global object) makes every value the script
  spells count as the helper's table, and past a bound every listed table; before, the helper
  through an alias, a destructuring or a string key got only `WRITE-UNRESOLVED-TABLE`. There, and
  where the script replaces the helper or `GlideRecord` or goes with `--raw`, a write of a record
  `A4S.table` makes is refused as one on its table and on a table the scan cannot resolve, and so
  is that of `A4S.mustUpdate` or `A4S.mustInsert`, also where the script replaces either helper or
  `A4S`; before, each was judged on its table alone, or, where the script replaced `A4S` or its
  `table`, on a table the scan cannot resolve alone. The scan decodes a string's legacy octal
  escapes too (FIX-141).
- A write through a name the script assigns `A4S` without declaring it (`api = A4S`) is one on a
  table the analyzer cannot resolve again, as before FIX-089: it needs
  `--allow WRITE-UNRESOLVED-TABLE` beside `--write`, which `--force` does not lift. Such a name is a
  member of the global object, so a read may still see the instance's own value of it, or one that
  code the analyzer does not see put there. Since FIX-089, `--write` alone sent such a write where
  the script read the name before assigning it, assigned it only in a function, a branch or a `try`,
  read it on a loop's turn before the assignment, copied it into another variable first, or ran code
  between the assignment and the read. The name still resolves as `A4S` itself where its only
  assignment is the program's first statement that may run code and its only read is the first
  thing the next such statement reads. Its record stays one on its table for every other rule: a
  write on it keeps the table's own rules (`WRITE-SECURITY-TABLE`, `WRITE-CODE`, `WRITE-SCHEMA`, …)
  beside `WRITE-UNRESOLVED-TABLE`, also in a function of the script it is handed to, where the
  analyzer follows the record into the function. So does a record handed to such a function that
  the analyzer cannot be sure of for another reason (a name the script also writes through the
  global object, a `with`, a helper the script may replace, a value of no known type beside it,
  another call that passes something else, a way into the function the analyzer does not see):
  there only `WRITE-UNRESOLVED-TABLE` was reported, so allowing it sent a write on a role, code or
  schema table. In such a function a table that only the instance's knowledge makes a code table
  (one with a script field) still gets no `WRITE-CODE`, and SECURITY.md names the handed records
  the analyzer does not follow (FIX-140). A read through such a name is judged as before, but
  its `setLimit` does not make the reads of its loop few (`PERF-GR-IN-LOOP` warns), and its
  `isValid()` and `isValidField()` vouch for no table or field (FIX-201).
- Claude Code's recipe denies the person's commands, `story frame`, `story approve` and
  `approval-key`, in the forms that name the CLI, also in `auto` mode (FIX-165): the twins FIX-194
  built for `add`, `use` and `class`, with one space between the command word and the name, a quote
  that closes the name or its path, `ai-4-snow.cmd`, `ai-4-snow.ps1` or `npm exec`'s `--`, and
  `story`'s verb one space after `story`, so `npx`, a path to the binary, `env`, `timeout` and
  `sh -c` are denied too. A second space between `story` and its verb asks. Shell quoting of the
  command word or of the verb, a tab, `node` with a path into the package and a form that hides the
  name escape the rules, as the recipe's limit says; a command whose text holds the name, one space
  and one of these commands (a `grep` for it, a commit message) is denied too.
- Claude Code's recipe denies `add`, `use` and `class` in the forms that name the CLI, also in
  `auto` mode (FIX-194): with one space between the command word and the name, a quote that
  closes the name or its path, `ai-4-snow.cmd`, `ai-4-snow.ps1` or `npm exec`'s `--`, so a path
  to the binary, `env`, `pnpm dlx`, `bunx`, `npx` and `sh -c` are denied too. No `*` stands between
  the name and the command word, so `kb find class` and the other allow-listed and ask-listed
  commands in their documented forms are never denied; a command whose text holds the name, one
  space and one of these words (a `grep` for it, a commit message, a `git -C` whose path ends in
  `ai-4-snow`, followed by `add`) is. Global flags before the command, a second space, a version
  after the name and a quote with anything else after it ask, now wherever the name stands, and
  so do the `.cmd` and `.ps1` shims; `node` with a path into the package and a form that hides
  the name or the command word escape the rules, as the recipe's limit says.
- Claude Code's recipe asks for a write in the forms that name the CLI, also in `auto` mode
  (FIX-163). Each `ask` rule for `run`, `probe`, `discover`, `history`, `migrate`, `agent`, a
  `check` path with `..` and the write flags has twins with a `*` before the name, so a path to
  the binary, `npm exec`, `pnpm dlx`, `bunx`, `env` and `sh -c '…'` ask too; a command word
  matches only whole or right after the name, so `kb table discovery_schedule` stays approved,
  and `check ./…` asks. A form that hides the name (a variable that holds it, text built inside
  `sh -c`), shell quoting of the command word or of a flag, a tab and, in the Bash tool, another
  letter case escape every rule, as the recipe's limit says.
- No surface suggests pre-approval (B-435). A new SKILL hard rule, repeated in the `AGENTS.md`
  block: never ask the user to pre-approve, to allow for the session, to add an allow rule or to
  remove an ask rule for `ai-4-snow run`, `--write`, `--allow…` or `--force`, nor to turn on a
  mode that approves everything, and never change the harness's permission settings; when the
  harness cannot ask, stop and give the user the command. Claude Code starts in `auto` mode,
  whose classifier may run a command no rule matches without a prompt, so its recipe asks for
  global flags before the command, `ai-4-snow.cmd`, `npx` and `check` of stdin or of an
  absolute, home or variable path too, and says to set
  `permissions.disableBypassPermissionsMode` to `"disable"` in a session that can write. The
  Copilot CLI recipe names the approvals and modes that remove the prompt (the session approval,
  a saved approval, allow-all, assisted permissions, Autopilot), never to be chosen for
  ai-4-snow. No recipe limit says any more that a form no rule matches asks, nor that `run` or
  `check` of another path always asks, and the limits on harness modes cite the vendor page and
  the version checked. README, docs/agents.md and the SKILL say that a write's consent today is
  the command line the harness shows, which a mode that approves everything removes; SECURITY.md
  lists what may be auto-approved under R-09 and says that what it prints goes to the model's
  provider.
- The never list judges the script of a `javascript:` value in a query as code of the script
  (FIX-113). Wherever `EXEC-QUERY-SCRIPT` refuses a string (an encoded query, the value of
  `addQuery`, a GlideQuery filter, `A4S.count`, any other string of the script; on a script that
  does not parse, a string literal, template or regular expression the text scan reads, each
  alone), a never-list write in the script of one of its values whose text the analyzer knows, up
  to the first text built at run time, is refused on every profile whatever the flags. Before,
  `--write --allow EXEC-QUERY-SCRIPT` sent it on a profile that is not protected. Refused by an
  `ANALYZER-INTERNAL` that names no flag, whose `next` says to write the value as one allow-listed
  helper call or to compute it in the script: such a script that does not parse where the instance
  may run it (at a value's start; after a `,` or an `@` of an operator that has such parts or that
  the analyzer cannot tell, as on the text scan or for an operator built at run time), with no
  text built at run time after it; the same in no value B-018's parser reads (a related query,
  `ORDERBY`, a term it cannot read, prose and markup too), read to the next `^` and through an
  escaped `^^`, where `next` says to reword a string that is not a query; more values than the
  never list reads (64 in one string; 64 scripts or 65,536 characters of them in one script); a
  string whose parts B-018 stopped following in order, or past its depth in a script that holds
  `javascript:`, where `next` says to build the value with fewer nested calls, variables, parts or
  alternatives; a failure of the parser or of the never rule on one; and, on the text scan, a
  `javascript:` outside a string literal it reads, in a comment, a template or a regular
  expression too, whose bounds the scan may misread. The literal write targets of such a script
  join the script's for `before()`. One allow-listed helper call keeps its verdict.
- The never list v5: `NEVER-CONTROL` also names the configuration tables the platform's product
  documentation names for the audit and MFA controls, so no flag unlocks a write that turns one
  off through them: any update of a dictionary entry (`sys_dictionary`) that sets its Audit flag
  or its attributes, whatever their value, or a field the analyzer cannot name; any write of a
  dictionary override (`sys_dictionary_override`), whose attributes replace an inherited field's
  on the extended table; and any write of the MFA criteria (`multi_factor_criteria`) and of the
  users' second factors (`user_multifactor_auth`, `sys_user_multi_factor_setup`,
  `sys_user_public_credential`). Such a write was `WRITE-SCHEMA` or `WRITE-SECURITY-TABLE`, which
  `--allow` unlocks, or `WRITE-DML`, which `--write` alone unlocks (`multi_factor_criteria`,
  `user_multifactor_auth`); it is refused on every profile now, and `before()`'s copy carries the
  tables. Other dictionary writes stay `WRITE-SCHEMA`; reads of these tables run. For
  `sys_dictionary` and `sys_db_object` (`NEVER-TABLE-ACCESS`), the rows narrowed to fields, the
  analyzer now also counts a field set where it lost track of it; a write of such a table beside
  one was sent with `--write --allow WRITE-SCHEMA`, and `--force` or `--allow EXEC-DYNAMIC-MEMBER`
  where another finding asked for them. A method chosen at run time (`gr[m](…)`, also as a
  tag) on such a record or on a value the analyzer cannot type, but not on `gs` or another
  platform or ECMAScript global, sets a field it cannot name unless every name it may have sets
  none; so does an element's `setValue` or `setDisplayValue` on a value it cannot trace to its
  field (a helper's parameter or return value); an element of such a table handed to code it does
  not follow, also as a tag's substitution, or stored, sets its field; such a record or element
  given to the script's own function (by a call, `new` or a tag, or as a parameter's default
  value), or taken by destructuring, is followed to code the analyzer does not follow, an array, a
  returned, thrown or yielded value; `Function` and `Array` take a record handed to them, as
  `Object` and `Reflect` do, and so does `JSON.stringify` given a replacer the analyzer does not
  see, also by a computed key or through `call`, `apply` or `bind`; a name read inside `with` on
  such a record or an untyped value may be its field, an element as the object of `with` is set
  by a bare setter, and a bare `getElement(k)` inside `with` on such a record is its element `k`;
  and a direct `eval` in such a script counts as any field. `before()`'s targets of either table
  carry the fields the analyzer counts as set anywhere in the script, so, for a write whose table
  the analysis resolves, `before()` refuses what the analyzer's never rule refuses. By design, a
  script that only reads `sys_dictionary` and writes through a value the analyzer cannot type is
  refused when, anywhere in the script, it sets one of the row's fields or a field the analyzer
  cannot name, also an unrelated one. The names are `verified: false` until an instance run
  confirms them; the documentation names no table of Scripting Governance's own (FIX-062).
- A tagged template's value is its tag's call's: `A4S.table`, `GlideQuery.parse`, a table global
  (`` GlideMultipleDelete`sys_user_has_role` ``, also through an alias) and a GlideQuery step used as
  a tag keep their table, so a write of a role or schema table is shown as one and needs its
  `--allow WRITE-SECURITY-TABLE` or `WRITE-SCHEMA` as its call does, and a read of a huge table its
  `--allow-heavy` (`PERF-HUGE-TABLE`, also `` A4S.count`…` ``). A template with `${…}` names a table
  the analyzer cannot determine, and a filter step run by a tag on the query itself counts as none.
  A tag's value stays partly unknown where the script may have changed what the tag returns, and the
  never list does not rely on its type anywhere, as before.
  Before, such a write was one to an unknown table (FIX-108).
- The nine rules of the analyzer's built-in table lists (`WRITE-SECURITY-TABLE`, `WRITE-PROPERTY`,
  `WRITE-SCHEMA`, `WRITE-UPDATESET`, `SIDE-EMAIL`, `EXEC-ASYNC-JOB`, `DATA-CREDENTIAL-TABLE`,
  `PERF-HUGE-TABLE`, `PERF-HOT-TABLE-SCAN`) compare a table's name in any letter case and without
  spaces around it, as the never list does, also where the text scan of a script that does not
  parse has the rule. Before, a write to
  `SYS_USER_HAS_ROLE` needed only `--write` (with knowledge, `--force --write`) where one to
  `sys_user_has_role` needs `--allow WRITE-SECURITY-TABLE`. A name that clears a write
  (`sys_user_preference`, a data table that no update set captures) counts only as it is spelled
  (FIX-096).
- The history's lines that an older CLI on the same data folder appends after the scrub's marker are
  cleaned too (FIX-131). Such a line kept its plain script and input hashes, and from a build before B-252
  a result's value, on disk until a purge; no command showed them. Every command that reads or
  writes history now reads the lines added to each file since it was last found clean, and scrubs the
  file again when one needs it; an append cut short becomes its placeholder the same way. A clean
  file is not rewritten. A note beside each file (`<instance>.jsonl.clean`) keeps how far it is known
  clean, so a large journal is read whole once, by the first command after the update.
- `history show` and `history list` mask every line by the current rules when they print it, whatever
  masking wrote it (FIX-119). Before, a line was masked only when it was written, so the reason,
  ticket, waiver, script, failure and message of a line from before the journal was masked, or
  under an older masking, printed as stored. A line written now prints as it did; a run's `started`
  line also names the masking version of its script (`maskVersion`), and an older masked script that
  does not parse prints as its outline. The journal's file is not changed: such a line stays in it as
  it was written until `history purge`.
- A variable that holds the global object (`var g = global`, `globalThis` or the top level's
  `this`, also through another variable) is judged as the global object: `g['eval']` and `g[name]`
  get `EXEC-DYNAMIC-MEMBER`, and a global reached through it its own rule (`EXEC-DYNAMIC`,
  `EXEC-JAVA`). So is a property of the global object that holds it (`this.o = this`), under its
  plain name too, and an operator's value read at once (`(0, global)['eval']`). Before, `g['eval']`
  gave no finding. A platform global read through such a name blocks as through `this`, so a guard
  like `var g = typeof global !== 'undefined' ? global : this; g.gs.info('x')`, also one that starts
  `var global = global || this;`, is refused now: name `gs` itself. Through a plain `var g = global`,
  `g.gs.info('x')` passes as before (FIX-049).
- `table` on a variable that holds nothing but `A4S` (`var api = A4S`), also through other such
  variables, makes a GlideRecord on its table as `A4S.table('syslog')` does (FIX-089). So a full scan
  of a huge table through it gets `PERF-HUGE-TABLE`, a field or a table the knowledge lacks its
  `KB-…` finding, and a write its table's own rules; before, the scan and the fields got none. A
  write there on a literal table no longer needs `--allow WRITE-UNRESOLVED-TABLE`, unless the script
  may have replaced the helper, or hands `A4S` or the global object to other code. The never list
  still judges what it gives as a value that may be anything, as it does a tag's. On both, a member
  read under a name at run time or named `caller` is refused (`META-WRAPPER-INTERNAL`; `caller` on a
  tag's record passed before), a negated `where` gets its `KB-…` finding, and a write method of
  another record run on it counts for that record's table too. A member of `A4S` written under a name
  the analyzer cannot tell counts as a replaced helper now too.
- The wrapper's `table` and `count` taken as a value (`var t = A4S.table; t('syslog')`), destructured
  (`var { table } = A4S`), read through a sequence (`(0, A4S.table)(…)`, `(0, A4S).table(…)`, an alias
  made through one), run after `new`, by `.call`, `.apply`, `.bind`, `Reflect.apply` or
  `Reflect.construct`, or under a member name read at run time, in calls and as tags, make the record
  or the count the direct form makes, beside a value of no known type (FIX-142). So a full scan of a
  huge table through them gets `PERF-HUGE-TABLE`, on a protected profile too, a table or a field the
  knowledge lacks its `KB-…` finding, a read before the query `CORR-NEXT-BEFORE-QUERY` and an update
  of the record they make `CORR-UPDATE-UNLOADED`; before, none did. A write through them still needs
  `--allow WRITE-UNRESOLVED-TABLE`. The record of an alias or a tag that may be anything else, where
  the script may have replaced the helper, is no longer dropped from the PERF and correctness rules,
  and its fields are checked against the knowledge; no check of such a record (`isValid()`) vouches
  for a table or a field. A count of `sys_properties` that may run something else than the helper
  (in such a form, where the script may have replaced it, or through an undeclared name that holds
  `A4S` and may hold another value, FIX-140) is no read in place either: a write of a table the
  analyzer cannot resolve beside it is refused as one of a property (`WRITE-POLICY-PROPERTY`).
- The wrapper's `table` helper in a form whose record stands beside a value of no known type (taken as
  a value, destructured, run after `new` or by `.call`, `.apply` or `.bind`, through an alias where
  the script may have replaced the helper, or as a tag where it may have replaced what a tag runs)
  keeps as many records as the direct form: 16 of them fit beside that value, and past that PERF reads
  each call's own table and those `.bind` may have given (FIX-197). So a full scan of a huge table
  named sixteenth, in one call's choice, in a choice of calls or tags, or through a copy, gets
  `PERF-HUGE-TABLE` as through `A4S.table` itself, on a protected profile too, also with `--force`;
  before, it got none, so with `--force` on a confirmed protected run it was a warning, and through
  such an alias or tags it passed. Where more of these records meet than a choice holds, or than the
  64 tables a record handed to a function is followed to, a taken form's go before an alias's or a
  tag's, so such a record beside a taken form's keeps its table's rules wherever it stands. Through
  such an alias, a record of a table the script names beside 15 or more of the alias's tables keeps
  its rules too (`DATA-SECRET-FIELD`, `WRITE-SECURITY-TABLE`, on a record handed to a function beside
  more than 64 such tables as well): before, a read of `user_password` there passed, and a role grant
  there had no `WRITE-SECURITY-TABLE`.
- A method that reads a secret field or property is judged as its call when it is the tag of a
  template or runs through `.call`, `.apply`, `.bind` or `Reflect.apply`, in parentheses and an
  optional chain, under a joined name, and through variables the method is kept in: it gets
  `DATA-SECRET-PROPERTY` or `DATA-SECRET-FIELD`, so it needs the same `--allow` and a protected
  profile refuses it. These count as a read of a secret whatever the name is: a template with `${…}`,
  a field list of which `.bind` was given more than the analyzer reads, a method used or passed on
  through variables more often than it follows, one bound again into its own variable, and one whose
  own `.call`, `.apply` or `.bind` is taken as a value. `(gr?.getElement)('password')` is judged by
  its field's name as the plain call is. Before, such reads had no `DATA-SECRET-*` finding (FIX-107).
- A write method run without being called by its name is judged as that write: through `.call`,
  `.apply`, `.bind` (called, or used as a tag) or `Reflect.apply`, in parentheses and an optional
  chain, under a joined name, and through variables the method is kept in. It gets the write's own
  findings (`WRITE-DML`, `WRITE-BULK`, `WRITE-UPDATESET`, `WRITE-SECURITY-TABLE`,
  `WRITE-PROPERTY`, `WRITE-UNFILTERED-BULK`, the `SIDE-*` rules, `CORR-UPDATE-UNLOADED`, the never
  list) for the record it is run on, and counts for `WRITE-NO-ROLLBACK`; a record the analyzer
  cannot tell is any table. A method of a record it knows that it does not follow to its call counts
  where it is taken. The other methods the rules judge (an event, an outbound call, …) follow the
  same way, so one kept in a variable (`var write = o.write || log; write('x')`) is judged as
  `o.write('x')` is. Before,
  `--allow EXEC-DYNAMIC-MEMBER` alone sent most of these, with no `--write`, no reason and no
  rollback warning (FIX-106).
- A script that does not parse (Rhino-only syntax) is judged for an unloaded write too: the text
  scan reports `CORR-UPDATE-UNLOADED` for an `update()`, `updateWithReferences()` or
  `deleteRecord()` on a new record that no `next()`, `insert()`, `isValidRecord()` or `get()` whose
  result is used loads anywhere in the text. Such a script is sent only with `--force --write`, so
  neither `--force` nor a comment lowers the finding; before, the update inserted a new record
  (FIX-088).
- A write method used as the tag of a template literal (`` gr.update`x` ``, `` gr.deleteMultiple`x` ``)
  is judged as its call, also on an alias, under a joined name and in an optional chain in
  parentheses: it gets the write's own findings (`WRITE-DML`, `WRITE-BULK`, `WRITE-UPDATESET`,
  `WRITE-SECURITY-TABLE`, `WRITE-UNFILTERED-BULK`, the `SIDE-*` rules, `CORR-UPDATE-UNLOADED`)
  beside `EXEC-DYNAMIC-MEMBER`, and counts for `WRITE-NO-ROLLBACK`. Before, `--allow
EXEC-DYNAMIC-MEMBER` alone sent it, with no `--write`, no reason and no rollback warning. A
  method called through an optional chain in parentheses (`(gr?.update)()`) gets them too
  (FIX-070).
- The names of the current update set and application that `run` shows in `capture`, and the `excerpt`
  of a page ai-4-snow does not recognise, are masked as log lines are. A secret in such a name showed
  whole, and one in the page could when it was short or had spaces or signs around it. A test now
  plants secrets in an instance's data and finds none in any command's output or stored file
  (B-241).
- A credential that a script made the name of a key in its result (`counts[value]++`) is masked, also in
  `resultCapped.shape`; two names that mask alike get a number. Masked too: the address a page redirects
  to and the script's own lines in a compile error's `source` (B-241).
- Masking knows more credentials, and every column the knowledge stores is masked by a kind it
  declares (B-240). Masked now wherever they stand (results, log lines, the knowledge, the history):
  AWS signatures and presigned URLs, Azure keys and SAS signatures, Google, GitLab, npm and Stripe
  webhook tokens, IFTTT keys, session ids, `Authorization`, `Cookie` and API-key headers, the password
  of a connection string, and the credential argument of `setBasicAuth`, `setRequestHeader`,
  `setStringParameter`, `setValue`, `gs.setProperty` and `encrypt`, in result strings too. A value in
  a result under a key such as `Authorization` or `g_ck` is replaced. Default values are masked as
  conditions are; names, labels and choices lose only a credential its own shape gives away. A 32-hex
  segment of a URL is kept as a sys_id on the instance's own host, in a URL with no host, after a
  table and in a form's URL, and masked anywhere else, where every one was kept before; the `sys_id`
  of a form's URL (`incident.do?sys_id=…`), dropped before, shows. `kb` and the pages also mask an
  override's default value that an older build stored as it was. The masking version is 9, so the
  next `discover` reads everything again.
- Broken text that names a secret is masked more strictly (FIX-118). A script the journal keeps that
  does not parse keeps only its outline (the language's and the platform's own words), also when it
  holds the text of a marker. In a condition, an encoded query or a log line that is neither code that
  parses nor a whole query, SQL condition or JSON, the values next to a secret's name and the runs
  shaped like a value are masked too, more of them where pieces are glued with no separator. In text
  that parses, a comment or a regular expression
  that names a secret, and a bare value the parser takes for a name, are read that way as well; the
  rest of it keeps the reading of FIX-002. Broken text can lose more than its values; what can still
  show is in SECURITY.md. The masking version is 8, so the next `discover` reads everything again.
- A script the journal keeps that names a secret, and a condition whose reading as code leaves code
  that parses and names a secret, is read as code, as a log line and, where it holds a literal that
  starts as an encoded query's term, as code that masks such a literal in a call's first argument;
  what any of these readings hides of the text stays hidden (FIX-144). Before, a value glued onto
  the code after it (`u_token=<value>gr.query()`) or a value in a call's string argument after a
  secret's name (`token = gr.addEncodedQuery('u_token=<value>^…')`,
  `u_password=<value>gs.info('api_key: <value>')`) could show there, which the masking before
  FIX-002 hid by reading every script as a log line: in FIX-002's glued pieces (the gluedfrag and
  `^`/`)` families of `test/mask-broken.test.js`, seeds 11, 12 and 13, 1,000 texts each), 19 values
  in the journal's script and 4 in conditions that B-250's masking hid showed; now none in the script
  and 3 in conditions, bare literals between statements that no rule finds. The run's log lines and
  the journal's other texts are masked as before. Such code can lose more than its values: brackets,
  quotes, a call that is a secret's value, the rest of a line; and the whole script or condition is
  one marker where one reading masks it whole (most often the reading as a log line, whose passes do
  not settle there, as on `main`) or where what the readings keep cannot be lined up in one way.
  Written, a script that does not parse is not read the third way at first, which could turn its
  outline into one marker; what the first round leaves, and a line read again when it is shown, is
  read the third way wherever it holds such a literal, so a line prints as it was written.
  `history show` and `list` read older lines this way when they print them. The masking
  version is 10, so the next `discover` reads everything again.
- A literal compound-assigned to a secret-named name (`token += '<value>'`, `||=`, `??=`, `&&=` and
  every other compound assignment), and in a secret's value the argument of `new String('<value>')`
  and the literals of the branches of a ternary whose condition names no secret, whatever the
  condition (`var password = x != null && x != '' ? x : '<value>'`,
  `k in o ? fn('<value>') : ['<value>']`, an object's values too), are masked in conditions, log
  lines, the journal's script and its other texts, and in encoded queries but for `^=` (FIX-145).
  Before, each showed in all of them. These rules only add to version 10's reading: where a text
  holds such a shape, both read it and what either hides stays hidden, so a value that version 10
  hides, such as one compared with a getter after a compound assignment
  (`token += gs.getProperty('x.api_key') == '<value>' ? a : b`), never shows. A ternary whose
  condition names a secret keeps version 10's reading. Where these rules' reading of such a text
  does not settle, the whole text is one marker, which is new for run-output log lines and the
  journal's free text: in the compound generator of `test/support/mask-corpus.mjs` (30,000 texts,
  and 30,000 targeted), log lines go from 13 and 53 whole markers to 32 and 80, scripts from 20 and
  68 to 47 and 99, conditions from 48 and 63 to 87 and 104; FIX-002's realistic scripts have none.
  The masking version is 11, so the next `discover` reads everything again.
- A bare secret in a `--reason` or a `--ticket`, with no name before it, is masked in the
  attribution trailer, in the journal and in what `history show` prints (FIX-157), and so is one in
  a profile's `SN_TICKET_WAIVER` and in a suppression's reason. Such text is read as a log line, and
  then every run shaped like a secret is masked whatever names stand around it: a run no program's
  names are like (letters of both cases in pieces that are no words, as base62 and base64 have) and
  a run of 20 or more base62, base64url or hex characters that the URL rule judges high-entropy and
  that is no field's name. Before, `--reason "deploy fix <value>"` and `--ticket CHG0001,<value>`
  kept the value in the trailer and the journal, and `history show` printed it; it now prints masked
  in a line written before too, and the file keeps such a line as it was. Ordinary reasons stay as
  written, but a full 40-hex commit id is masked too, and so are a name whose short pieces a digit
  parts and one that holds a date; a value shaped like a GUID or a sys_id, or of letters that read
  as words or are of one case, still shows. The masking version is 12, so the next `discover` reads
  everything again.
- The guide's hard rule on secrets says that a `--reason`, a `--ticket` and a suppression's reason
  never hold a secret, a token or a password, and that a ticket is named by its number, and the
  `--reason` and `--ticket` help of `check`, `run`, `probe`, `discover` and `doctor` says so too:
  masking cannot find a secret with no shape of its own (one shaped like a GUID or a sys_id, or of
  letters that read as words or are of one case) without masking the platform's ids and plain words
  (FIX-213).
- A literal that is the first argument of a call in a secret's value and reads as a log line's
  text, a secret's name with `:` or `=` or a JSON object (`token = gs.info('pwd: <value>')`,
  `u_token=gs.info('{"u_token":"<value>"}')`), is masked in the journal's script, written and
  when `history show` reads the line back, and in conditions (FIX-146). Before, each showed its
  value there. The rule only adds to version 12's reading: what that hides stays hidden. In the
  log-style family of `test/support/mask-corpus.mjs` (6 seeds of 1,500 texts), the 51 values of
  this class that version 12 shows are now 0, and none that version 12 hides shows. The masking
  version is 13, so the next `discover` reads everything again.
- A term of an encoded query in the first argument of a call that is a secret's value
  (`token = gr.addEncodedQuery('u_token=<value>')`, `token ??= gs.getProperty('u_token=<value>')`)
  is masked as an encoded query in a log line and in a condition that does not parse (FIX-147);
  before, each showed its value there. Every literal argument of a call that is a secret's
  value, in any position, that no reading places (`token = gs.info('login failed, pwd: <value>')`,
  `gs.info('the password is <value>')`, `gs.info('[{"token":"<value>"}]')`, a name of more than 64
  characters before `:` or `=`, a second argument: `token = gr.get('u_x', '<value>')`) is masked whole
  in the journal's script, in conditions and in log lines; a getter's key in such a value is hidden too.
  The rule only adds to version 13's reading: what that hides stays hidden. Over-masking, measured
  with `test/support/mask-corpus.mjs`: 7 literals made whole in the journal's script, 45 in
  conditions and 50 in log lines in FIX-002's families (3,600 texts, which plant calls in secrets'
  values on purpose), and 15, 22 and 122 in the query family (900 texts); an ordinary script or log
  line is not over-masked. The values that show in conditions fall from 603 to 63 and in log lines from
  376 to 36 in the query family. family. The masking version is 14, so the next `discover` reads everything again.
- A secret's value that stands after a group or after a call to its end
  (`pwd=abc("activeNOT^NQu_tokenSTARTSWITH<value>"); token=("^")+'<value>'`,
  `sessionToken = abc('activeNOTu_api_key>x')<value>`, `token = (x) + <value>`) is masked, for digits,
  lower-case letters and mixed values, in the journal's script (written, and when `history show` and `list`
  read it back), in conditions and in log lines (FIX-148; the item named log lines, and the rest was widened
  at the owner's decision); before, a log line showed the bare value or quoted one after a call, and the
  script and a condition the literal after a group. In conditions and log lines every literal is also read by
  FIX-157's shapes (a random run, a run url.highEntropy judges), whatever names stand around it; a 32-hex
  sys_id stays. Both only add to what version 14 hides. Measured with `test/support/mask-corpus.mjs`: the
  3,490 values of this class that version 14 shows (4 seeds of 750 texts, three readings) are 0 and nothing
  version 14 hides shows (7,500 texts); over-masking against version 14 in 4,500 texts of the older
  families: 4 more markers in the script, 454 in conditions, 437 in log lines. The masking version is 15,
  so the next `discover` reads everything again.
- A literal compared with any operand in a secret's value is masked, in the journal's script (written, and
  when `history show` and `list` read it back), in conditions and in log lines, after `=` and after every
  compound assignment: `var token = gs.getProperty('x.api_key') == '<value>' ? a : b`, also with `===`, `!=`
  or `!==`, the literal first, and with `current.getValue('u_token')` (FIX-149); before, the literal showed.
  It only adds to what version 15 hides. Measured with `test/support/mask-corpus.mjs`: the 1,712 values of this
  class that version 15 shows (4 seeds of 750 texts, three readings) are 0 and nothing version 15 hides shows
  (8,700 texts); over-masking against version 15 in 5,700 texts of the older families: 63 more markers in the
  script, 74 in conditions, 67 in log lines; on 132,554 ordinary lines of the repository's text files one gains
  a marker (0.001%). The masking version is 16, so the next `discover` reads everything again.
- A ternary's branches in a secret's value are masked whatever the condition, in the journal's script (written,
  and when `history show` and `list` read it back), in conditions and in log lines: a literal, a literal argument
  of a call and a number of two or more digits (`var token = current.u_token != '' ? '<value>' : z`,
  `var token = x ? 'a' : fn('<value>')`, `var token = x ? 918273 : 0`), also with a `/` in the condition as a
  division or a regular expression, and a condition that cannot be placed masks both branches; and a literal
  joined by `+` to a masked literal is masked whole, in every reading (`"u_token=" + "<value>" + "^active=true"`)
  (FIX-207); before, these showed. It only adds to what version 17 hides. Measured with
  `test/support/mask-corpus.mjs`: the values of the ternary family that version 17 shows (4 seeds of 750 texts,
  three readings) are 0 and nothing version 17 hides shows (6,300 texts); over-masking against version 17 in 3,300
  texts of the older families: 44 more markers in the script, 90 in conditions, 94 in log lines; on 152,382
  ordinary lines of the repository's text files three gain a marker (0.002%). The masking version is 18, so the
  next `discover` reads everything again.
- A script line, a condition or a log line that names a secret has every literal on it masked whole: a name behind
  `^=` in an encoded query, an operator or a keyword written as a JSON `\u…` escape, a comment between `new` and
  the callee, a regular expression that escapes the operator, a function body, a quote in a comment or a
  bracket-indexed name in a ternary's branch, a value that is a type name (`password = 'string'`), and, in a script
  over 256 KB, the rest of a line after a stray sign; the value after `CONTAINS`, `DOES NOT CONTAIN`, `SAMEAS` or
  `NSAMEAS` (also `STARTSWITH`, `ENDSWITH`, `LIKE`) on a secret's field is masked, after white space too and whatever its length, in a condition, a log line and a JSON line's string; a name behind white
  space or more than three closing brackets before its `:`, and a name with more than four digits after a masked
  value, is found; on broken text the merge hides every character that any one reading hides (FIX-248); before, these
  showed; an object's key stays readable on such a line, as before (a gate failure of the first cut, which masked keys). It only adds to what version 19 hides. Measured: of 229,856 distinct ordinary lines of the repository's
  text files 0.99% gain a marker in at least one of the three readings (script 0.28%, condition 0.95%, log line
  0.98%). The masking version is 20, so the next `discover` reads everything again.
- A result value written before B-252 could stay on disk in a part of a history line that the
  scrub kept as it was: a finished line glued onto a `started` or `blocked` line in a file the
  scrub had already marked, an entry glued where a value starts, a line past the 1,024-piece cap
  or 512 levels of nesting, text after something that is not JSON, and a line over 64 MiB, which
  was copied byte for byte; B-239's scrub version 2, which drops plain hashes, kept those parts
  too. No command showed such a value. The scrub is now at version 3: the next history read or
  write rewrites once more every file that version 1 or 2 marked, and the old layout's folder,
  with both rules in one rewrite, and keeps no part of a line as it was unless it is JSON. A part
  it cannot parse becomes what `history` shows of it (a placeholder, or a long line's leading
  plain members and its size), and a part `history` shows nothing of becomes a
  `{"kind":"dropped"}` line with its size, and its time and run id only in the form the CLI writes
  them. Readers skip that line, `history purge --before` removes it by its time, `history` shows
  the same runs as before, and a file version 3 marked is not rewritten again. The temporary file
  of a rewrite that was cut short (`<instance>.jsonl.tmp-<pid>`), which could hold such a value
  and which nothing removed, is removed by the next history command and by `history purge`, under
  its journal's lock (FIX-057).
- `doctor --offline` writes nothing, and its `-i` is a profile name. Before, `-i` was not checked:
  `-i ../../../x` made `x`, outside the data folder, the profile's knowledge and state folder, so
  the auth check read a file there, and the knowledge check converted what it took for an old flat
  layout there into a build, moving its files. The knowledge check also converted the old flat
  layout of any profile once a failed conversion had left an empty `builds/` beside it. Now `-i`
  takes a profile name by the rule of every command: anything else exits 64 with
  `failure: "config"` before anything is read, and a name without a profile gets the profile check
  only. The knowledge check reads an old flat layout where it is and reports it, and converts,
  deletes, records and locks nothing, also while a replaced build is due for deletion (FIX-023).
- With Node's own proxy support on (`NODE_USE_ENV_PROXY=1` or `--use-env-proxy`, from Node 22.21
  and 24), the tunnel's CONNECT, with the `Proxy-Authorization` of the proxy `HTTPS_PROXY` names,
  went through the proxy that `HTTP_PROXY` or `http_proxy` names, which the proxy parser never read
  once `HTTPS_PROXY` was set: over TLS to an `https://` one, which the parser refuses, or in clear
  text to another http proxy (seen on Node 22.22, 24.15 and 26.15). The transport now opens its own
  connections, the CONNECT's and a direct request's, so Node's proxy support never routes them, also
  once a Node release applies it to every agent, as Node's main branch does. `doctor` warns about
  `NODE_USE_ENV_PROXY=1` in its proxy check and about `--use-env-proxy` in its node-options check,
  and a protected instance refuses both, the flag in `NODE_OPTIONS` and on node's own command line,
  with exit 64 before any request. `doctor`'s transport check no longer says that
  `AI4SNOW_TRANSPORT=fetch` ignores `HTTPS_PROXY` whatever the setting (FIX-043).
- The analyzer's findings quote the instance's knowledge when the KB rules run (choice labels and
  values, table and field names, the build tag), and are now marked as instance data: `check`,
  `run`, its dry run and their refusals with exit 3 (`blocked`, and `protected` for a write)
  list `analysis` in `untrusted`, and the warning "instance data contains instruction-like text
  in analysis" comes when what of the instance the findings print looks like instructions to an
  agent; the rules' own words and the script never raise it. Before, a choice label planted with
  an instruction reached the agent in a finding's `fix` with neither, also in `check`, which an
  agent may run without asking (FIX-011).
- A password or token written into `SN_INSTANCE` (`https://user:<password>@host`, a path or a
  query) is never printed. `run`, `probe`, `discover`, `doctor` and `add --host` name
  `SN_INSTANCE` (or `--host`) as the problem and show at most the parsed host name, only when it
  is a plain dotted DNS name (a value that is itself one shows); `instances` shows such a host
  empty, with the `problem`, as protected and not ready (FIX-014).
- `META-WRAPPER-INTERNAL` also refuses a member read by a computed name the analyzer cannot
  resolve, from a value that may be a function, `arguments` or `this`: one it cannot type (a
  function, `arguments`, `this`, a parameter, a global, a call's result), or one whose type the
  script may have forged. The name may be Rhino's `__parent__`, `__proto__` or `caller`, through
  which a script could reach the run's wrapper and print forged markers, and a name built by
  `join`, grown by `+=` or decoded by `String.fromCharCode` passed (`(function () {})[name]`,
  `arguments[name]`, `A4S.table[name]`); so did one a `with` block can change, and a computed key
  that destructures. Only a record, a record's field, an array or object literal and a string
  vouch for a value, here and for B-227's read of `.caller` alike, which passed on a forged value
  before (a GlideQuery, a user, a session and another class's instance never do: `new Object(x)`
  returns `x`), and only while the script cannot forge the type: a record's lapses in a script
  that writes a member named like what it rests on (`A4S.table`, its class, a constructor's
  `prototype`) on a value whose type does not vouch, or that reaches `A4S.table` and uses its own
  top-level `arguments`, which can re-point the wrapper's `A4S` parameter; every type lapses in a
  script that defines members, sets a prototype or reads a property descriptor
  (`Object.defineProperty`, `setPrototypeOf`, a `__proto__` key, `getOwnPropertyDescriptor`),
  copies members into a value whose type does not vouch, writes one by a name it cannot resolve
  on such a value, has a variable named `arguments`, or uses `with`, `Proxy` or `Reflect`; a
  member written on a record or a literal of the script's own (`out.table = …`) forges nothing.
  It is a certain block on every profile: neither `--force`, a comment nor any flag lowers it,
  and its fix says to use a literal name; the message says when the type is one the script may
  have forged. A number (a loop counter, `list[i - 1]`), the `for … in` key of the same object
  (`for (var k in row) row[k]`, `A4S.params` too, while nothing can re-point the object or make
  a scope member an enumerable key), a name that folds to a string, a write (`this[k] = v`, and
  the copy `this[k] = opts[k]` inside `for (k in opts)`) and a computed name on an array or
  object literal, a string, a record or a field stay data, so `list[i]` and `gr[field]` pass as
  before; a read such as `row[key]` on a parameter, `JSON.parse(text)[key]` or `A4S.params[name]`
  outside a loop over it now blocks, and `this[k]`, which `--allow EXEC-DYNAMIC-MEMBER` sent, no
  longer runs. In a script that does not parse, the text scan, which cannot type a value, refuses
  any computed name it cannot spell (right after a `}` too), and now reads a scope member's name
  joined from literals (`['__par' + 'ent__']`) or held in a variable it spells (FIX-041).
- `run --kb` no longer reads a build that an older masking version masked while it is kept for
  readers in flight. Until the first command that asks an hour after the replacement deletes it
  (FIX-032), `run --kb <id>` of it was accepted, and the analyzer, the run's domain and its
  staleness check read its files without masking them again. It now exits 64 with
  `failure: "knowledge"` before anything is sent, with the message a deleted build gets, which
  names the current build. The current build and a kept build of the current masking still serve,
  and a build the check accepted serves the whole run, also when a discover publishes another
  meanwhile (FIX-040).
- The knowledge the analyzer reads masks a field's reference qualifier, and the labels, names and
  values it may show (a table's, a field's and a choice's label, a choice's value, a scope's name
  and vendor), again while the current build is of an older masking version, as `kb` masks what it
  shows; a domain's name is masked again wherever it is shown. Until a discover replaced such a
  build, a qualifier, or a name, label or value (such as a choice's label or value in
  KB-CHOICE-VALUE's fix, or a run's domain name) stored before a masking upgrade, reached the
  analyzer or the output without the current masking. The names the analyzer looks up or matches
  (tables, fields, scope namespaces, script includes) are read as stored. A test plants a secret in
  every free-text column of such a build, and in every label and name but those keys and the
  identifiers, and pins that none reaches the analyzer, a run's domain or its staleness check
  unmasked (FIX-060).
- A write-mode run (`--write`, or a write or tier-X operation the analyzer found) never posts
  without a durable `started` line, on any profile: the line is appended under the journal's lock
  and flushed to disk (fsync; on creation its folder too, except on Windows) before the POST.
  When that fails (an I/O error such as `EACCES` or `ENOSPC`, or the lock still held after 10 s)
  the run exits 2 with `failure: "io"`, `ran: "no"` and `io: {code, path, retryable}` (`EBUSY`
  for the lock), and nothing is sent; a protected instance's `io` names `EBUSY` for the lock too.
  `--no-history`, `--no-rollback` and `--raw` with `--write` are refused before the script is
  read and before any request (`run`, its dry run and `check`): exit 64 on an unprotected or a
  protected profile (on a protected one B-227's refusal of `--no-history` and `--raw` comes
  first) and on a missing one (`config`). These come first: B-931's checks of `--approve` (and in
  `check` of the run's `--timeout`, `--max-result` and `--ticket`), exit 64 too; a profile file,
  `<config>/default` or the instances folder that cannot be read (exit 70); and, when a test or
  the eval harness sets the story seam, the run guard's `not-built` (exit 3). `check` now resolves its profile and B-227's refusals before it reads the
  script, as `run` does: a wrong profile is reported before a wrong script, and on a protected
  profile `--raw` or `--allow-heavy` with a missing script is now `usage` rather than `input`.
  `--no-history` and `--raw` are also refused when the analyzer finds a write or tier-X operation
  without `--write`, before any request and before B-931's approval gate, which so hands out no
  `approveHash` for a run that is refused; the refusal's hint says what the journal and the
  rollback context give. A write the analyzer misses runs as a read. Every history append (`started`, `finished`, `blocked`) now takes the
  journal's lock for the append alone and is flushed before it returns, so a
  `history purge --before` running at the same time keeps it. Before, `run --write --no-history`
  posted with no journal line, an unprotected write-mode run whose journal could not be written
  only warned, and an append to a scrubbed file took no lock (B-024). With B-023's single flight
  the `started` line goes once the in-flight lock is held and a write's marker is on disk, before
  the sign-in: `busy`, `unresolved` and the flight's `io` come first and leave no history line, so
  a write's `unresolved` refusal is never hidden behind a journal that cannot be written; and a
  `started` line that cannot be written removes the write's marker again, so the script is not
  left `unresolved`. A write B-931's gate refuses, and a nonce that B-020 refuses (which `sendRun`
  now refuses before the flight), leave no lock, no marker and no `started` line; and `sendRun`
  refuses (exit 70) a run whose caller passes no write-ahead.
- A run against another host no longer hides a clone recorded for an instance. `live.json` keeps
  the last live identity of each instance (by instance key, the newest first, eight at most; the
  one record of an older version's file counts for its own host only), a knowledge build is
  judged by the record of its own instance (a run's own record over the stored ones), and a run
  against another host, with a marker or without one, never replaces that record, relabels the
  `STALE.md` it led to (which names the build's host) or removes it. A `probe --capabilities`
  result is judged by its host's record too: a later record of that host with another build tag,
  `instance_name` or `instance_id` voids it, also when another host ran last, and a probe whose
  answer carries no build tag records its own host's last one. Before, such a run overwrote
  `live.json` and deleted `STALE.md`, and with the profile pointed back `kb status` showed the
  knowledge as current (`stale: false`) (FIX-020).
- `discover --resume` no longer continues across a changed instance identity. The checkpoint
  records the instance's `instance_name` and `instance_id`; when either differs from what the
  instance on the same host reports now (a clone or reset), the resume exits 2 with
  `failure: "extract"`, deletes the staged rows, publishes nothing and asks to re-check the
  profile's credentials and data class before a full `discover`. Rows that an open handle holds
  are left in place, and the message says so; a later `--resume` stops again while the checkpoint
  is among the rows left and the identity differs, and otherwise starts over. The stop records the identity it read as a run does (`live.json`, `STALE.md`) when
  the current build is of that host, so `kb` flags a current build of the other instance stale
  at once. A checkpoint of another host starts over as before, and so does one that cannot show
  the same instance (written by an older version, or a name or id only one side reports); an
  instance that reports neither value still resumes on host, build tag and specs alone, as
  before. `discover --incremental` reads everything when only one of the instance and the
  current build reports a name or id, instead of merging into that build. Before, a resume after
  a clone published the rows of both instances under the second one (FIX-021).
- The person's commands `story frame`, `story approve` and `approval-key` accept nothing before
  them (`ai-4-snow --pretty story approve S1` exits 64), and the Claude Code, Codex and Gemini CLI
  recipes deny the three; Copilot CLI's snippet denies them too, but its two-word patterns are
  unverified; VS Code and Cursor cannot deny one. None of these recipes approves them, and each
  that cannot be relied on says so. `run` and `check` refused
  `--approve` as not built yet (B-931, which has built it since) before the script or any
  `--file` was read and before any request (B-919).
- A `javascript:` value in a query is judged before the script is sent: it passes only as one call
  of an allow-listed read-only date or user helper with literal arguments
  (`javascript:gs.daysAgoStart(7)`, `javascript:gs.getUserID()`, …;
  `src/analyzer/data/query-script.json`). Any other script, in any term (`^`, `^OR`, `^NQ`), an
  `@` part of a `BETWEEN` or `ON` value or a `,` part of an `IN` value, in the value of
  `addQuery`, a GlideQuery filter or `A4S.count`, split across known parts of a query the script
  joins, or in any other string of the script, is `EXEC-QUERY-SCRIPT` (X), refused on a
  protected instance; its finding names the query's `table` (a new optional field of the
  `check`, `run` and error documents). Before, the analyzer skipped such values, so a "read"
  whose query deleted rows when it ran passed on a protected instance (B-018).
- ai-4-snow starts only with a short allow-list of node's own flags (`node <flags> …/bin.js`):
  `--enable-source-maps`, `--max-old-space-size`, `--no-warnings`, `--no-deprecation`,
  `--trace-warnings`, `--trace-deprecation`, `--dns-result-order` and the CA choices
  `--use-system-ca`, `--use-openssl-ca` and `--use-bundled-ca`. Any other exits 64 (`failure:
"usage"`) before a file is read, on every command and profile: V8's `--trace` prints every call
  with its arguments, and `doctor`, `instances` and the proxy check of `run`, `probe` and `discover`
  parse the profiles, so `node --trace …/bin.js doctor` printed every profile's password (FIX-017).
  Watch mode (`--watch`, `--watch-path`) exits 64 too: node removes those flags from the process it
  reruns, so the protected refusal never saw them, and a confirmed protected run repeated without a
  new confirmation, or a `run --write` with whatever the file then held, whenever a watched file
  changed; ai-4-snow now refuses the `WATCH_REPORT_DEPENDENCIES` that node sets there (FIX-017).
- `doctor` fails on `--tls-keylog` in `NODE_OPTIONS`, which makes Node write the keys of its TLS
  connections to a file (a captured sign-in, the password with it, could be decrypted), and
  `doctor --online` does not sign in under it; it was a warning. It judges node's own command line
  too, which it did not read. Its `ca` check names OpenSSL's CA store when
  `--use-openssl-ca` or the Node build's default puts it in use, and the system store from
  `--use-system-ca` or `NODE_USE_SYSTEM_CA=1` as each platform reads it (the keychain on macOS,
  the Windows certificate store, elsewhere OpenSSL's file and folder), and warns about
  `--use-openssl-ca`, about `SSL_CERT_FILE` and `SSL_CERT_DIR`, which choose OpenSSL's file and
  folder, and about `OPENSSL_CONF`, which chooses the OpenSSL configuration every Node process
  loads (it can load a provider module), by name, never their values; it rated them ok and named
  Node's built-in list even with OpenSSL's or the system store in use. Its `tls` check warns about
  `SSLKEYLOGFILE`, by name, which an OpenSSL (3.5 or later) built with key logging writes every
  TLS connection's keys to. A protected instance now refuses a set `SSLKEYLOGFILE` (Fedora 45's
  Node links such an OpenSSL, so it would write a protected sign-in's TLS secrets there),
  and the flags that write the process's memory or environment to disk during a sign-in: V8's
  `--heap-snapshot-on-oom` and `--heap-snapshot-on-gc` and `--build-snapshot` (a heap snapshot
  with the password in it), and `--report-on-signal`, `--report-uncaught-exception`,
  `--report-on-fatalerror` and Node 26's `--report-on-process-timeout` (a diagnostic report with
  the environment in it), also spelt with `_`
  or, for V8's flags, one dash (`-heap_snapshot_on_oom`, read as `-h` before). A protected
  instance now also refuses node's `--config-file` (Node
  26, with or without its file, and the spelling Node 26 shows for
  `--experimental-default-config-file`): the config file's `nodeOptions` can set node flags, such
  as `--tls-keylog` or `--require`, while node's command line shows only the config file, and
  every command that signs in went through. Node 22 and 24 also read a config file named by any
  argument, the CLI's own too, so `run` refuses a script operand that starts with a config-file
  flag (`-- --experimental-default-config-file.js`) there as well. The refusal of
  `--use-openssl-ca`, `--tls-keylog`, `--openssl-config` and `--openssl-shared-config` (B-227)
  and of the config files is now tested on every command that signs in (FIX-017).
- Masking, the shapes B-250 left: a term on a secret-named field is masked whatever its operator,
  also in an encoded query inside a condition, where in a string literal its value runs to the
  term's `^` or the literal's end whatever it holds, and on into a literal joined by `+`
  (`addEncodedQuery('u_api_keyINkey1, key2')` masks both keys, `'u_tokenLIKE' + '…'` the second
  literal); the literal is found by reading the quotes from the start of the text, so a quote of
  the other kind earlier in it (`'short_descriptionLIKE"x"^u_tokenLIKE…'`) is text; a condition's
  comments and regular expressions are skipped, so their quotes open nothing (`/['"]/`, `// it's`;
  a `/` after `++` or `--` divides), and in a comment a term after its `^` is read as one in a
  literal; a quote right before a term opens a literal where none is open, while inside a string
  of the other kind (`"Run 'active=true first"`) the reading stays as it is and that term's value
  ends at its `^` or that string's end (`"see 'u_tokenLIKE…'…"`), so a later comparison's literal
  is masked as before; and a value that holds a quote of the other kind is masked to its end while
  the reading goes on from that quote, so where the quotes pair wrongly (a prose apostrophe in a
  log line) the literal of a comparison the value ran over is masked too; a quote at a value's
  start that would end the value empty opens it instead (`^u_token='…'`, also in a comment, where
  values end at a quote of either kind), one of another kind opens a literal of its own
  (`user 'bobpassword=` and a backtick before `'…'`), a "closing" quote glued to a word opens a
  literal glued to the value (`user 'bobu_token=u_note='…'`), and `==` glued to a field compares,
  also across a line break. Outside a literal a term with a sign runs on over a `,` that no white
  space follows (`query: u_token=a,b` masks both), and a quoted value is masked as its literal
  (`u_tokenLIKE'…'`). A value that took the secret-named name glued to it
  (`u_tokenLIKE<value>token == '…'`, also in a string: `'u_tokenLIKEtoken == '…'`), a quoted secret
  name read as a value and a URL's marker when the URL's last part holds such a name, at its end or
  with any operator after it (`=`, `==`, `!=`, `:`, a word one such as `LIKE`), maybe with the start
  of its value (`${protocol}://host/key/<value>current.u_token == '…'`,
  `…/key/<value>password=='…'`, `…/token/<value>u_token=<value>'…'`, whose glued literal and, in an
  encoded query, the rest of the term are masked) are read on as that name, also in an encoded
  query and where white space parts the name from its operator, so the value its operator takes is
  masked too; a compared operand that is code is read on from its start after a marker, so a call
  glued into it is read, a value that took a call's start is read on at the call
  (`password=='r.setBasicAuth('u', '…')`), in an encoded query a value runs to its term's end also
  after a marker, and the literals in a call's later arguments are masked in an encoded query too. A
  quote right after a marker, or after a secret-named name and its operator (also a term's at a
  string's end: `'client_secret=' += …`), that ends the string they stand in, with no letter, digit,
  `_` or `$` after it, opens no literal: the next literal is masked as such
  (`current.u_url == 'https://host/x?api_key=…' && current.u_token == '…'`), and after a name the
  value is what the string is joined to after `+`, `+=`, `.concat(` or `,`, its literals masked and
  its code kept (`'https://host/x?token=' + '…'`, `'…?api_key='.concat('…')`,
  `gs.info('API token: ', '…')`, `r.setEndpoint('…?api_key=' + key); var password = '…'`; an
  object's key that is a quoted secret name is read as a name instead,
  `{"label": "Password:", "password": "…"}`; after a URL's marker that took the name, also a literal
  side by side with its string); B-250 read such a quote as the start of a value and showed the
  literal after it (`var u = '…?token=…'; current.u_password = '…'`). That holds where what follows
  the quote reads as code: a join before a literal, the end of a statement or a call that more code
  follows (comments skipped, in a log line after a statement's end where code follows them;
  commented-out code that only comments follow is read as text there), or a joined literal or an
  argument up to the text's end; a value of prose after a stray quote (`token = "+aB3/x="`) is
  masked as a value, as B-250 masked it, and so is prose after a literal that is only a secret-named
  term with an empty value (`set 'client_secret=' to …`), read on at a call whose `(` ends it, so
  that a getter compared there is masked. In a comment only a string that the comment's own quotes
  open ends there, so what the released masking left in commented-out code is masked whatever it
  starts with; in a log line, for a URL's marker, only the quote right before the URL tells where
  its string ends. The journal masks the script it keeps as a condition is read, as code
  (`maskScript`), and its other free text as a run's log lines and a reason are read, as log lines,
  where a `,` or `;` that more of a value follows now starts the value (`apiKey=,…`), unless a field
  of its own follows (`token=,user=admin`). Every element of a list and of SQL's `IN ('…', '…')` is
  masked, and `>=`, `<`, `NOT LIKE`, GlideRecord's `CONTAINS` and `DOES NOT CONTAIN` count as
  operators; any other quoted word in capitals counts as one only in `addQuery`, `addOrCondition` or
  `addCondition` before a third argument, so elsewhere it is masked as the value
  (`gs.setProperty('x_acme.api_key', 'ABCDEF', …)`), and the literals in the arguments after a
  call's value are masked too, also joined ones (`g_form.setValue('u_password', '…', '…' + '…')`). A
  literal compared first (`'…' == current.u_token`) and the value a getter with a default is
  compared with (`gs.getProperty('x_acme.api_key', '') == '…'`) are masked; a `${…}` placeholder
  counts as a URL's scheme or base, also inside a condition (`${protocol}://user:…@host/…` loses its
  user info and keeps its host); the path segment after a secret-named one is masked whatever it
  holds, a `%2F` in it, a sys_id or a GUID too (`/token/abc/`; only an action word such as
  `/token/refresh` and a `${…}` placeholder stay), and so is the rest of a segment after a
  secret-named or hook segment written behind a `%2F` inside it (`/v1/abc%2Ftoken%2F…`; the whole
  segment when it also holds a `name=value` or matrix value); a webhook host's first segments go
  through these rules as any other segment does (a token, a high-entropy segment, the segment after
  a secret-named one). Every value the knowledge stores and every text a run shows is masked again
  until masking it again changes nothing (three passes at most; text that a third pass still
  changes, such as `u_token=' 'u_token=' 'u_token=' 'u_token='…`, becomes one marker), so what is
  stored masks to itself, also text whose structure a first pass breaks
  (`token = ab\'…' == current.u_token`). The masking version is 7, so the next `discover` reads
  everything again and `kb` masks older builds when it shows them. Tests now pin that the flow page,
  `kb field` and `kb table` mask rows an older build stored unmasked, that what is stored masks to
  itself, and that an endpoint over 500 code points is cut with the `kb grep` that prints it whole
  (FIX-002).
- Through an `HTTPS_PROXY` tunnel, the certificate of an instance addressed by IP is checked
  against that IP address; it was checked against the proxy's host name, so a proxy with a valid
  certificate for its own name received the sign-in. An `https://` proxy setting, which received
  the CONNECT and its Basic credentials in clear text (on port 80 when it named no port), is
  refused with exit 64 before any request like `socks5://`; `doctor` fails on it instead of
  warning, and `doctor --online` no longer signs in through a proxy setting that `run` refuses.
  A proxy password with an unencoded `/`, `?` or `#` is refused naming only the variable: the
  URL parser read the user name and the password's start as the proxy's host and port, which
  `doctor` printed and the transport would have connected to (FIX-001).
- A table-existence check (`gs.tableExists()`, `gr.isValid()`) no longer turns off the field
  checks of that table: a misspelt field on it is still reported, refused with `--write` and
  checked on the instance before line 1. Before, a `--write` delete with such a guard and a
  misspelt filter was sent, and the platform, which drops a condition on an unknown field,
  deleted every row. `isValidField(name)` vouches for the name on that record's table only, and
  a field name with capitals is looked up in lower case, so `addQuery('Active', …)` is reported
  against `active` instead of skipped (FIX-010).
- A field written as its label, or with capitals or spaces, in a filter or as a write target
  (`addQuery('Assignment group', …)`, `setValue('Priority', …)`) is a certain `KB-UNKNOWN-FIELD`,
  with or without knowledge: a warning on a read, refused with `--write` on every profile, and
  neither stale knowledge, a suppression comment nor `--force` lowers it; with knowledge it names
  the field whose label it is. Before, such a `--write` loop ran, and the platform, which drops a
  condition on an unknown field, updated every row (FIX-008).
- `agent install` and `agent uninstall` refuse a symbolic link or junction below the named
  folder (a linked `AGENTS.md`, skill folder or parent) before anything changes, write through
  exclusively created temp files, and count a CRLF copy of the skill as unchanged (B-254).
- Instance hosts and profile names are validated (B-012).
- Masking v2, first part: knowledge endpoints keep scheme, host, port and path only (user info,
  query values and fragments dropped; webhook, token, `name=value`, e-mail and high-entropy path
  segments masked; sys_ids, GUIDs and `${…}` kept), and the value compared with a secret-named
  field is masked by a tokenizer (`token == "…"`, `!=`, `setBasicAuth`, also across line breaks,
  in escaped JSON, after `.toString()` or `+ ''`, with the literals joined to it and a
  `getProperty` default; in a condition a value that is code, such as `previous.u_token`, stays,
  while in a log line a value is data whatever its shape), in an encoded query only up to its
  term's `^`. Vendor tokens (AWS, Slack, Stripe, GitHub, …) are masked in the knowledge and
  redacted in run output, as are URL credentials and webhook paths. The masking version enters
  every dataset's spec hash, page `source_hash` and the page manifest, so the next discover reads
  everything again and pages render again; before it reads anything, it deletes any staging area
  of an older masking (a `--resume` of its rows starts over); every other build of an older
  masking, the one a discover replaces included, stays for readers in flight only until the
  current build has been current for an hour, when the first command that asks deletes it (OD-36,
  OD-62, FIX-032); `kb` masks every value again when
  it shows one, also the compared value the released masking left after the marker it put on `==`
  (`a =[REDACTED:secret] "…"`), and warns once while the build predates the masking. `kb grep`
  matches the masked whole line and cuts a hit over 2,000 characters with a pointer (`--max 1`
  prints it whole) (B-250).
- `platformError` (B-255), the platform's error line that decides a run when no wrapper marker
  came back (`--raw`, an exception that escaped the wrapper), the `message` and `stack` of a
  script error (a compile error's, or a result marker's excerpt) and the session messages
  (`platformMessages`) are redacted like `logs` on stdout and in spill files; they came back raw.
  The reason `discover` keeps for a dataset it skipped is masked the same way (B-250).
- Installs never run package scripts (`.npmrc`), and CI actions are pinned to commit SHAs
  (B-101).
- Every script the CLI posts now carries the attribution trailer, not only a `run`: each
  `discover` page (`// ai-4-snow <version> discover <id> <dataset> p<n> reason: … ticket: …`),
  the discover's instance info script (`… discover <id> info …`) and the `probe --capabilities`
  compile test (`… probe <id> capabilities …`), each with its command's local history id. README
  and SECURITY.md already promised this; a static test now checks that every call that posts a
  script passes a trailer (B-257).
- The history keeps no result values on any profile (`AI4SNOW_HISTORY_RESULTS` is ignored), and
  its result shapes carry no key names: every object is a map with its value types and size
  (`{"<map>":"number","size":120}`), since any key can be picked by the data. The result
  fingerprint is an HMAC under a key per profile, derived from the install's secret
  `<config>/history.key` (0600), instead of a plain sha256; the agent recipes deny reads of that
  file where the harness can. History from before is scrubbed by the next history read or write,
  which checks every file of the history folder each time and the old layout's until it is done,
  every entry kept (a line cut short by a crash keeps only its id, time and outcome), and
  `history show` never prints an old value. History files are streamed in chunks and rewritten
  through a flushed temporary file, and `history purge` without `--before` deletes a file of any
  size (B-252).
- `check`, `run` and `run --file` refuse to read local secrets (exit 64, nothing of the file
  printed): ai-4-snow's own folders (also at their defaults while `AI4SNOW_HOME`,
  `AI4SNOW_CONFIG`, `AI4SNOW_DATA`, `XDG_*` or `LOCALAPPDATA` move them), the files profiles
  link to, absolute paths in `AI4SNOW_*` variables, `~/.ssh`, `~/.aws`, secret files by name
  (`.env*`, `*.env`, `*.pem`, `*.key`, `.netrc`, `.git-credentials`, `.npmrc`), devices and
  pipes, any file with other hard links, any path with a `..` segment, and a `.ai4snow/` path
  that leaves that folder through a link. Analyzer findings quote the script (`snippet`, `edits`,
  a suppression's `reason`) only when it is a file in the working folder's `.ai4snow/`; for any
  other file and for stdin they come without its text and without suggestions. Their snippet,
  message, fix, suggestions and suppression reasons show secrets masked (in snippets a
  secret-named `KEY=value` value whole), and edits that would copy a secret are dropped. `check`
  makes no request and writes nothing, not even a knowledge cache, and agent recipes
  auto-approve it only for a script in `.ai4snow/`, as OD-37 decides (B-251).
- A protected instance is read-only (OD-11): `--write`, and every write or tier-X finding,
  exits 3 with `failure: "protected"`, `needsUserConfirmation: false` and a `next` that names no
  flag, whatever the flags; `check -i <protected>` refuses the same writes. `--write` alone
  carries a finding of its own, `META-WRITE-REFUSED` (line 0), so no block comes without a
  finding, and every refused finding there carries the new `resolve: "none"` instead of
  `"approve"`: nothing unlocks it. `--no-history`, `--raw` and `--allow-heavy` exit 64 there
  (OD-30, B-227).
- `check -i <protected>` judges the script as anywhere else: a read is no longer blocked for the
  missing confirmation (nor in `run --dry-run`), and the output adds `protected: true` and
  `consent`, the confirmation and the ticket the run will need (OD-30, B-227).
- A confirmed `run`, `discover` (every mode), `probe` (with `--capabilities` or not) or
  `doctor --online` on a protected instance needs `--ticket`, unless a person wrote
  `SN_TICKET_WAIVER="<who, why>"` into the profile; `probe` and `doctor` take `--ticket`. The
  waiver shows in `instances` (`ticketWaiver`), `doctor`, the command's `target`, the history line
  and the trailer (`ticket: waived`). `--ticket` takes ticket IDs only, on every profile:
  one or more comma-separated IDs, at most 120 characters, each an ASCII letter or digit and then
  letters, digits and `. _ : # / -`; a sentence (`N/A for read-only`, `No ticket provided`), a
  look-alike letter, a placeholder ID (`n/a`, `tbd`, `test`, `x`, `0`, …) or an ID that starts
  with `waived` exits 64 (OD-30, B-227).
- Reasons, tickets and the ticket waiver are normalised (NFKC) and lose invisible characters
  (zero-width spaces, the soft hyphen, bidi controls) before the trailer and the history
  (B-227).
- On a protected instance `AI4SNOW_ALLOW_INSECURE_TLS=1` and node flags that weaken, log or
  replace TLS or the CA store (`--tls-keylog` and `--openssl-config` among them), load or run
  code, or open a debugger or a heap or core dump (`--abort-on-uncaught-exception`), in
  `NODE_OPTIONS` or on node's own command line, exit 64 before any request (OD-30, B-227).
- `doctor`'s `node-options` check warns about the same list (and fails on `--tls-keylog`,
  FIX-017), read as Node reads `NODE_OPTIONS`:
  it missed `--tls-keylog`, `--openssl-config` and quoted flags, and showed `-r./file` with its
  path (B-227).
- On a protected instance the history line is written before anything is sent, or nothing is
  sent: exit 2 with the new `failure: "io"` and `io: {code, path}`; `probe` and
  `doctor --online` journal their sign-in there the same way (OD-30, B-227).
- On a protected instance `--force` lowers nothing in a script the analyzer could not parse
  (`ES-RHINO-EXT`, `ANALYZER-INTERNAL`): only a text scan judged it, so no PERF rule ran and a
  write inside `with` went unseen. Its wrapper has no `A4S.mustInsert` or `A4S.mustUpdate`
  (B-227). Its PERF blocks stay forceable and suppressible until B-273 (OD-30).
- `A4S.mustInsert` and `A4S.mustUpdate` reached through an alias or a parameter
  (`var h = A4S; h.mustInsert(gr)`, `function save(api, gr) { api.mustUpdate(gr); }`), taken
  without a call (`var f = A4S.mustInsert`, `.call`, `.apply`, `.bind`), destructured
  (`var { mustInsert } = A4S`), and in the text scan of a script that did not parse, are writes;
  they passed as reads, so such a run needed no `--write` and recorded no rollback (B-227).
- A script that names the wrapper's internals, `__a4s` or `__ai4snowResult`, or reaches them
  through Rhino's `.__parent__`, `.__proto__` or a read of `.caller`, is blocked on every profile
  with `META-WRAPPER-INTERNAL`, which neither `--force`, a comment nor any flag lowers: through
  `__a4s` it could insert past the analyzer (`__a4s.api.mustInsert(gr)`), or print a forged
  result (`A4S.table.__parent__.emit('R', …)`), a forged capped result (`__a4s.emit('T', …)`) or
  forged instance identity (`__a4s.meta = …`, which reached `live.json`) (B-227).
- The wrapper's error, capped and meta markers no longer change with what the script does to
  built-ins and globals: the prelude captures `JSON.stringify`, `gs.print`, the built-in methods
  and the meta marker's platform calls before the script's first line, reads the build and
  instance identity then, and writes those markers by hand. A script that set
  `Object.prototype.toJSON` (or replaced `JSON.stringify` or `gs.print`) could forge the build,
  instance identity and update set that `live.json` keeps. `META-WRAPPER-INTERNAL` also blocks a
  change of `JSON`, `JSON.stringify`, `gs.print`, a `toJSON` on a built-in's prototype, or
  `Function.prototype.call`/`apply`, assigned or defined; polyfills of other methods stay
  allowed (B-227).
- `add` refuses line breaks and other control characters in `--host` and `--user` (exit 64): a
  user name with a line break wrote a key of its own, such as `SN_TICKET_WAIVER`, into the
  profile (B-227).
- A script that holds a bidi embedding, override or isolate (U+202A–U+202E, U+2066–U+2069), a
  zero-width or invisible format character (U+200B–U+200F, U+2060–U+2064, U+FEFF) or a Unicode
  tag (U+E0000–U+E007F), in code, a comment or a string literal, is blocked on every profile with
  `META-HIDDEN-CHAR` (Trojan Source, CVE-2021-42574): one finding per line with the column and
  the code points (past 100 such lines, one more for the rest), also when the script does not
  parse or the analyzer fails on it, and neither `--force`, `--allow`, `--write` nor a comment
  lowers it. Reading removes a file's own leading byte-order mark; a mark the reader leaves is sent, so it is
  blocked at line 1, column 1. The escaped spelling (`'\u202E'`) passes. The rule, the output
  escaping and the new `--file` warning share one set in `src/untrusted.ts`. A `--file` that
  holds such characters runs, with one warning per parameter naming it, the code points and
  their count, in the run's and the dry run's `warnings`. The error document of a failed command
  (exit 3, 64 or 70, a blocked `run` among them) now escapes these characters as every other JSON
  document does: a syntax error's message or a quoted snippet carried them raw (B-021).
- The never list v1 (`src/never/never-v1.json`): a script that changes or deletes the instance's
  evidence or forges audit and history rows (`NEVER-EVIDENCE`), writes one of its controls
  (`NEVER-CONTROL`), writes the platform's application tables (`NEVER-PLATFORM-APP`) or the access
  fields of `sys_db_object` (`NEVER-TABLE-ACCESS`), or writes `ai4snow.policy`
  (`WRITE-POLICY-PROPERTY`), is refused on every profile with `failure: "blocked"`, whatever the
  flags or comments. The finding carries `never: true`, `analysis.neverList.version` names the
  list, and `--allow` of a never rule exits 64; on a protected profile `ai4snow.policy` is now
  refused as `blocked`, not `protected`. A write the analyzer cannot tie to a table counts as a
  write of a listed table when any string of the script names it, outside a typed record's field
  arguments, `gs`'s log text and an error's message, and as a write of each listed property the
  script spells when it also spells `sys_properties`; `next` then says how to make the table
  visible. A script only the text scan judges (a Rhino extension, or one the analyzer fails on) is
  refused when it writes and its code or strings name a listed table or property, or the first
  argument of a record class, split between variables and literals, may be one; `next` says to
  fix the syntax, or to report an analyzer failure. It is an accident guard: a table name built at run time, a property name the
  analyzer cannot resolve, code in a string and Java are not seen (SECURITY.md, Analyzer limits).
  SECURITY.md no longer calls the instance's execution history a record an agent cannot change
  (B-019).
- A write method used as the tag of a template literal, or a method reached by a computed name
  used as one, is `EXEC-DYNAMIC-MEMBER` (tier X), so it is refused on a protected profile and
  needs `--allow` elsewhere: it was seen as a read, so a protected instance did not refuse a
  tagged write (B-019).
- The never list follows a table-argument variable that grows in every position: a known suffix
  added to a start the analyzer cannot read (`t += '…'`), a prepend (`t = s + t`), a template that
  holds the variable, and such a variable given to another are refused when the name may be a
  listed table's, also in a script only the text scan judges. Only an earlier value followed by an
  unknown part was followed, and nothing that grows in the text scan. A variable whose parts are
  all known counts as the names they make, so `var t = 'sys_'; t += 'user'` is no longer taken for
  a listed table (FIX-065).
- The never list reads the `--file` texts of a run, its dry run and `check --write` as strings of
  the script: a write on a table the analyzer cannot tell (`new GlideRecord(A4S.params.t)`) is refused on every
  profile when a file names a listed table, and a `sys_properties` write when one names a listed
  property. `--write` alone sent it (FIX-064).
- `GlideProperties.set` is a system property write, `WRITE-PROPERTY` (tier X) as `gs.setProperty`
  is: it was judged as `GlideUpdateSet.set()` (`WRITE-UPDATESET`, tier W), so `--write` alone sent
  it. It now needs `--allow WRITE-PROPERTY` and is refused on a protected profile, on the class,
  an alias, `global.GlideProperties`, a computed method name, and in the text scan of a script that
  does not parse; through `.call`, `.apply` or `.bind` it is `EXEC-DYNAMIC-MEMBER`, as
  `gs.setProperty` is, and the never list reads the property name given there. In a script that
  names `GlideProperties`, also in parts the analyzer reads (`'Glide' + 'Properties'`), a `set()` on
  a value the analyzer cannot type counts as `GlideProperties.set` too; elsewhere it stays
  `WRITE-UPDATESET`. In any script, a never-list property given to such a `set()`, or to a
  `setProperty` or `set` taken by destructuring (also in a loop head or inside a rest element) or
  any method taken under a key the analyzer cannot resolve, and called, is refused as the never
  list's row; in a script that does not parse, `set` as a member or a key counts as a property
  write however it is called or taken, so such a script that names a never-list property is
  refused (FIX-063).
- `check`, `run` and `run --file` refuse the usual credential stores, not only `~/.ssh` and
  `~/.aws` (exit 64, nothing of the file printed or sent): every hidden entry directly below a home
  folder and everything below it, except `~/.ai4snow` and the working folder's own `.ai4snow/`
  (the homes are `HOME`, `USERPROFILE`, on Windows also `HOMEDRIVE`+`HOMEPATH`, and the
  account's); the credential stores `~/.config/gcloud`, `~/.azure`, `~/.kube`, `~/.docker`,
  `~/.gnupg` and `~/.config/gh`, and on Windows `%APPDATA%\gcloud`, `%APPDATA%\gnupg` and
  `%APPDATA%\GitHub CLI`, where `APPDATA` points and at its default below each home; the files that
  `KUBECONFIG` (each of its list), `AWS_SHARED_CREDENTIALS_FILE`, `AWS_CONFIG_FILE`,
  `AWS_WEB_IDENTITY_TOKEN_FILE`, `GOOGLE_APPLICATION_CREDENTIALS`, `REGISTRY_AUTH_FILE`,
  `PGPASSFILE`, `TF_CLI_CONFIG_FILE` and `NPM_CONFIG_USERCONFIG` name, the folders that
  `DOCKER_CONFIG`, `GNUPGHOME`, `GH_CONFIG_DIR`, `CLOUDSDK_CONFIG` and `AZURE_CONFIG_DIR` name, and
  `gh` and `git/credentials` below `XDG_CONFIG_HOME`, wherever they are;
  `~/.config/git/credentials`, and a `.pypirc` anywhere; and where a link in such a store leads, a
  file or a folder. Each store is walked for those links at most 12 folders deep and 10,000
  entries; while one cannot be walked whole (past a bound, a folder that cannot be listed, or one
  that goes away during the walk), or a home cannot be listed or holds more than 10,000 entries,
  only files in the working folder's `.ai4snow/` are read. This holds through a link, in another
  letter case and by an 8.3 short name. Each refusal names its class of path, and its hint says to
  copy the script or file into the project, for example into `.ai4snow/`, or after a change to run
  the command again (FIX-025).
- Inside a story frame an agent's script passes only with FRAME-READ-STRICT's positive list of
  read APIs (`src/analyzer/data/frame-read-strict.v1.json`, version 1, a source per row):
  GlideRecord, GlideRecordSecure and GlideAggregate reads with literal queries, a field's reads,
  GlideDateTime, `gs.getProperty`, JSON, `A4S.table`, `A4S.count`, `A4S.params` and ECMAScript's
  own objects. Anything else the analyzer sees in the script's text (a class off the list, the
  top level's `arguments`, a write method, an evaluator, `gs.include`, a script include,
  `Packages`, printing, a write to anything but the script's own literals, a method that changes
  a value the script does not own, `Object.create` with property descriptors, a function it did
  not write as a value (kept in a variable, a literal, a member, an argument, a return, or anything
  read off it, `.call`, `.apply`, `.bind` and `.valueOf` included) instead of called where it is
  named, a call on its own value or an untyped one under a name where such a function may stand
  (a reviver's return and a prototype set at run time included), a function it did not write
  under a member a built-in calls by itself, a reflective member,
  `__a4s`, `javascript:` in a string it writes or the analyzer resolves, a query term that is
  not a literal, a script that does not parse) is
  refused on every profile with `resolve: "none"`: no flag or comment lifts it,
  `--allow FRAME-READ-STRICT` exits 64, and `next` lists the allowed APIs. A string built at run
  time, the platform's own conversions and listed statics' receivers are among its limits
  (SECURITY.md). It applies once a command opens frames (B-915, B-948); without a frame no verdict
  changes. The evidence POSTs register their golden templates in
  `src/story/evidence-templates.ts`, where a property test fails a generator that reads its
  parameters other than by handing them to `wrapScript` whole, once, and keeps 10,000 hostile
  parameter sets, filled at every parameter each generator declares, inside `A4S.params`, and a
  committed report counts the rule's refusals over the corpus's read scripts (B-967).
- The attribution trailer of a `run` and of `probe --capabilities` ends with `n=<tag>`, 16 hex
  digits of SHA-256 over a fixed prefix and the nonce of the POST's wrapper, and is the posted
  script's last line, right before the wrapper's closing line; the command makes the nonce before
  its `started` history line, which keeps the tag as `nonceTag` and never the nonce. A `--raw` run
  and a `discover`'s scripts keep the trailer without a tag. `findTrailer` (in `src/protocol.ts`)
  gives a posted text's trailer only for the run's tag, so a reader of execution history matches a
  run by its tag, never by the trailer's text. In the trailer's reason, ticket and detail an `=`
  after a non-space is written `:`, so free text never reads as `n=` or a story field. A script
  that holds a line imitating the trailer (a comment line whose text starts with `ai-4-snow`, a
  string or template literal's line that starts with `// ai-4-snow`, or any line that starts with
  a `*`, or a `/` followed by `/` or `*` (with or without spaces between them), and then the name,
  whatever a lexer makes of it; the name in any case, dash or spacing, after NFKC, with format,
  default-ignorable and control characters read both as nothing and as a space) is blocked on
  every profile with `META-TRAILER-FORGED`, also when it does not parse (then through the
  comments, strings and templates the fallback masker finds, every line as above, and every `//`
  or `/*` followed by the name), and neither `--force`, `--allow`, `--write` nor a comment lowers
  it; a `--file`'s content is not judged. The dry run's `wrapped` shows the tag of its fixed
  nonce, so its `inputHash` stays the run's (B-020).
- `META-HIDDEN-CHAR` also refuses the invisible and direction characters that B-021's set lacked:
  U+061C ARABIC LETTER MARK, the soft hyphen U+00AD, the Hangul fillers (U+115F, U+1160, U+3164,
  U+FFA0; a variable named by one of them shows blank, and it passed), U+180E MONGOLIAN VOWEL
  SEPARATOR, U+034F COMBINING GRAPHEME JOINER and the variation selectors (U+180B–U+180D, U+180F,
  U+FE00–U+FE0F, U+E0100–U+E01EF), anywhere in a script, names, comments and string literals
  included, also when it does not parse, on every profile, and no flag or comment lowers it. A
  variation selector after a pictograph is refused too: write an emoji presentation sequence as an
  escape (`'\u26A0\uFE0F'`), which passes. They joined the one set in `src/untrusted.ts`, so JSON
  output escapes them as `\uXXXX` (JSON.parse gives the same string back), the `kb` Markdown views
  show them escaped, the instruction tripwire reads through them, and a `--file` that holds them
  gets the hidden-character warning. A `--reason`, a `--ticket` and a profile's `SN_TICKET_WAIVER`
  lose every character of the set too, the Hangul fillers, U+034F and the variation selectors
  among them, which the format-character cleaning left in: a reason made only of them now meets
  neither `--write`'s reason requirement nor a protected confirmation's (exit 64, nothing sent), and
  the trailer and the history hold none of them (FIX-067).
- With knowledge, a bulk write whose filter negates a value the field cannot hold is refused with
  `--write` (exit 3, nothing sent), and neither `--force`, a suppression comment nor stale
  knowledge lowers it: `addQuery('assigned_to', '!=', 'admin')` then `deleteMultiple()` ran with a
  warning, and as a reference compares sys_ids the condition excluded nothing, so every row with an
  assignee was deleted. The negated conditions are `!=`, `NOT IN`, `NOT LIKE` and
  `DOES NOT CONTAIN` (in `addQuery`, GlideQuery's `where` and encoded queries); the values, those
  the knowledge proves the field cannot hold: one that is no sys_id, or text no sys_id contains,
  against a reference, a record's own sys_id or a `document_id`, and a choice's label or text a
  whole-number field cannot hold against a choice field. A value it does not prove void (a child
  table's or an inactive choice, a value in other letter case or, for a number, in another
  spelling, text that is no number where 0 is stored, text that may match through `%` or `_`, a
  table's name against a reference to `sys_db_object`, the global scope's `global`) gets a finding
  that says when it excludes no row (FIX-120 refuses it too). The writes are
  `deleteMultiple()`, `updateMultiple()`, GlideQuery's, and `update()`, `deleteRecord()` and
  `mustUpdate()` (A4S's, or a value's the analyzer cannot type) that may run more than once on the
  query's record, or in any loop around a step of the record, around a call of a function that
  steps it, or in a function its stream calls per row (one the analyzer cannot resolve, or a
  per-row method taken without a call, included), also through the script's own functions; a
  write whose record the analyzer cannot tell counts, and a member taken under a key it cannot
  read counts only in a script with a write it cannot rule out, so a read keeps its verdict. The
  finding (`KB-REFERENCE-LITERAL`, `KB-CHOICE-VALUE`) names the write and says that it reaches
  every row the other conditions select. The same filter with a sys_id or a stored value passes,
  `=` and `IN` keep their warning, as a read and a single-row write (also in an Optional's
  `ifPresent` or `map`) do, and a list given as an array is now read as one in a string is. The
  policy refuses the certain warnings of these rules by name, not every certain KB warning
  (FIX-095).
- The never list v2 adds `WRITE-UPDATESET-SWITCH` and `WRITE-UPDATESET-LIFECYCLE`: switching the
  update set or the application (`GlideUpdateSet.set`, a `setCurrentApplication*` or
  `setCurrentUpdateSet*` call, also by a computed name the analyzer reads or, in a script that
  names the method, cannot read, a write of the preferences `sys_update_set`, `updateSetForScope*`
  and `apps.current_app` through `setPreference`, `savePreference` or a `sys_user_preference`
  record, or of a preference whose name the analyzer cannot resolve) and the update set's
  lifecycle (any write of `sys_update_set*`, `sys_remote_update_set*` or `sys_update_preview_*`,
  an insert into `sys_update_xml`, `GlideUpdateSet.create` and its other methods but `get`, and a
  class or global whose name holds `UpdateSet`, `Upgrade`, `Backout` or `Commit` that no catalogue
  names) are refused on every profile, whatever the flags or comments; `--write` alone sent
  `GlideUpdateSet.set()`. A preference record's name counts only when its filter selects by name
  alone (an OR with another field, `^OR` or `^NQ` widens it) and the variable holds that one
  record (a GlideQuery's, only in the chain the write is built from); a name that spells
  `javascript:` is known only at run time; a GlideUser's method chosen at run time counts as a
  preference write; a class word counts on any use in a member of a namespace (`SNC`, `global`,
  `Packages`, `x_*`, `sn_*`; also through an alias, a destructured key or `with`) and of a value
  the source shows may be one, and in a capitalised member of any other value only where it is
  used as a class (built, called, extended, also through an alias), so data such as
  `JSON.parse(t).CommitId` stays a read; a write through a variable inside `with` on an untyped
  value counts as one of a table the analyzer cannot resolve. `--allow`
  of either exits 64, and `next` says that a person selects the set and the application in the
  instance's UI. Another literal preference name stays `WRITE-PREFERENCE` (W) (B-259).
- Every method of `GlideUpdateManager2` but `saveRecord` (`loadXML` and the others) is on the never
  list as the update set's lifecycle (`WRITE-UPDATESET-LIFECYCLE`), until a PDI shows what each
  does: called, taken without a call or run through `.call` on an object the analyzer types, it is
  refused on every profile, whatever the flags or comments (SECURITY.md names what it does not
  see). Before, such a call had no finding. `saveRecord` stays `WRITE-UPDATESET-ADD` (X), except
  where the analyzer cannot follow the call: taken into a variable and run through `.call`, and, in
  a script that does not parse, where the class or its object is used other than as a plain variable
  or straight after `new`, or where any function is run through `.call`, `.apply` or `.bind` or by a
  computed name other than one string literal. The list is now version 4, so an `approveHash` issued
  before no longer matches a write (FIX-114).
- On a knowledge build whose `fields.tsv` is gone or cannot be read, though its `meta.json` counts field
  rows, or whose lookup of a table's fields fails, a write of any table is `WRITE-CODE` (tier X), refused without
  `--allow WRITE-CODE`; its message says that the fields could not be read and names `discover`, and
  a file that cannot be read is now a warning of `check`, `run` and the dry run, as a missing one is.
  A folder, a pipe or a link to a device in its place counts as one that cannot be read; a pipe there
  held a script that looks a field up for good.
  Before, a write of a table whose script field only the knowledge names went with `--write` alone.
  Reads, a build whose file reads and an instance without knowledge are judged as before (FIX-255).
- Knowledge that was built and cannot be used counts as unread, not as absent: a write of any table is
  `WRITE-CODE` (tier X), refused without `--allow WRITE-CODE`, where the build that `current.txt` names is gone
  or has no usable `meta.json` and no complete build was taken in its place, where its `tables.tsv` is gone or
  cannot be read, and where `current.txt` is there and cannot be read. The message says why and names
  `discover`, and an upgrade first for a build that a newer version wrote. Before, such a write was judged as on
  an instance never discovered. Reads, an instance never discovered, a build of another host or instance and a
  complete build taken in the named one's place are judged as before. Every file of the knowledge is now opened
  without a wait and only as a regular file: a pipe in the place of one held the command for good, `discover`
  too, whose staged files are now looked at first (FIX-318).
- A write of `ecc_queue` or `ecc_agent*`, and the MID probe helper `JavascriptProbe`, are
  `EXEC-REMOTE-MID` (tier X), and `GlideUpdateManager2.saveRecord` is `WRITE-UPDATESET-ADD` (tier
  X); all were W. Table writes get the rule of their named group, each X: `WRITE-SECURITY-TABLE`,
  `WRITE-SCHEMA` (no longer also `WRITE-SECURITY-TABLE`), the executors (`EXEC-ASYNC-JOB`,
  `EXEC-REMOTE-MID`) and `WRITE-CODE`, for a table with a script field (by `internal_type` in the
  knowledge, else `src/analyzer/data/code-tables.json`: `sys_script*`, `sys_ui_action`,
  `sys_ui_policy*`, `sys_choice`, `sp_widget`, their known child tables such as
  `sp_header_footer`, …), outside `sys_*` too: `sp_widget` and an application's script table were
  W. Every other `sys_*` table stays `WRITE-SECURITY-TABLE`, so `--allow` of one group no longer
  approves another's write. A group's and a code table's names match in any letter case, as
  FIX-096's lists do. A table rule's finding carries `table` (B-259).
- With knowledge, a check that a table exists (`gs.tableExists()`, `isValid()`) exempts no table
  the knowledge lacks in write mode, wherever it sits: its `KB-UNKNOWN-TABLE` is reported and
  asserted before the script's first line, as an unchecked table's is, and with `--write` refused
  (exit 3, nothing sent) on every profile. Before, such a check, even a `return gr.isValid();`
  after the write, turned the finding off, so a `--write` delete over a misspelt filter on a table
  newer than the knowledge ran with a warning, and the platform, which drops a condition on an
  unknown field, deleted every row. Write mode is the CLI's: `--write`, or a write or tier-X
  operation the analyzer found, so a write `--allow` runs without `--write` (`gr[m]()`, `eval()`)
  counts too, as does any write the analyzer cannot rule out. Only a read keeps its check: it is
  neither reported nor asserted, so it keeps its own answer for a missing table (FIX-123).
- A field written as its label, or with capitals, is a certain miss wherever the KB rules read a
  name: as a field of an encoded query (`addEncodedQuery('Assignment group=network')`, a
  one-argument `addQuery`, `A4S.count`, `GlideQuery.parse`, `ORDERBY`, `GROUPBY`), its
  `KB-ENCODED-QUERY` is refused with `--write` (exit 3, nothing sent), with or without knowledge,
  on every profile, and neither `--force`, a suppression comment nor stale knowledge lowers it;
  before, it was a parse warning, with knowledge only, and an `updateMultiple()` over it updated
  every row. In a read (`getValue('Assignment group')`, `gr['Assignment group']`) it warns and,
  with knowledge, names the field. FIX-008's refusal now holds on any record or query, also one
  whose table the analyzer cannot tell (a helper's parameter, `A4S.params.table || 'incident'`,
  `getRefRecord()`) or that may be `null`, in `query(field, value)`, `query(encodedQuery)` and
  `_query`, in an encoded query built at run time up to its first value the analyzer cannot read,
  and for every literal (up to 16) a name, key or query variable written with literals may hold
  (`var f = 'Assignment group'; if (…) f = 'Caller';` passed). A run in read mode checks no such
  name, nor a member read with capitals, on the instance before the script's first line any more,
  so a read with one warns and runs instead of stopping (FIX-034).
- What the analyzer or its text scan cannot complete or resolve now fails closed: the never list
  cannot be excluded, so the run is refused on every profile and no flag sends it, not `--force`,
  `--write`, `--allow` or `--allow-protected`. A script the analyzer fails on (a nesting deeper than
  its walk) was judged by the text scan alone beside an `ANALYZER-INTERNAL` that `--force --write`
  sent on a profile that is not protected, so what only the walk refuses (`this.<Name>` in a
  function, a member of a function's return value or of a namespace handed to the script's own
  function) ran; its `ANALYZER-INTERNAL` now names no flag, and `next` names none. On a `--raw` run,
  which has no wrapper to refuse it, a switch called by a method name built at run time is refused
  as `WRITE-UPDATESET-SWITCH` before any request; the policy passed it as an approved write, which
  only the CLI's refusal of `--raw` in write mode kept from running. A member read by reflection
  (`Reflect.get`, a property descriptor's `value`, also through `Reflect.apply`, `.call`, `.apply`,
  `.bind`, an alias, destructuring, `with`, the global object, or a bracketed name that is a literal
  or that the analyzer folds to one string) is read as that member, so an update-set or application
  switch, a never-list property write or another never-list call reached that way is refused; a
  getter, `Reflect` or `Object` held where the analyzer does not see its call, or reached by a
  bracketed name it cannot fold to one string, a function that a call of code it does not see
  returns, given an object and a name, and the values of anything but data enumerated
  (`Object.values` of a parameter) read a member by a name it cannot resolve, on both paths; and a
  switch method's name handed to code the analyzer does not see
  (`lib.getter()(gs, 'setCurrentApplicationId')`) counts as that call. A member called by a
  `for … in` key, also through a variable it is taken into, of a value that may hold a switch
  method, counts as each switch. A `set(…)` called by its bare name inside `with` on
  `GlideProperties` or on a value the analyzer cannot type, also through `call` or `apply`, is a
  property write on both paths: a never-list property given to it was `EXEC-DYNAMIC-MEMBER` only,
  which `--allow` unlocks, or nothing in a script that does not parse. `next` no longer asks for
  `--force --write` beside a block no flag lowers (FIX-112).
- A class-word member (a name that holds `UpdateSet`, `Upgrade`, `Backout` or `Commit` and that no
  catalogue names) of a value that may hold a class is the never list's `WRITE-UPDATESET-LIFECYCLE`
  on any use but data, in any letter case, in the analyzer and in the text scan: whatever wraps it
  on its way to `new`, a call or a tag (`||`, `&&`, `??`, `?:`, a comma, an assignment), a static
  method called through it (also by a Glide read method's name, `exec` or `test`), a call but an
  ECMAScript method's on what an ECMAScript method of it gives, any call on a member below it or on a
  local that holds one, the member handed to a helper or a
  platform class, held in an array, an object or a member, returned, thrown or spread, also through
  an alias, a static member or a destructured binding, given to `JSON.stringify` beside a replacer or
  as one, written inside `with` to a name the block does not bind, or given to a name the script does
  not declare in that function or one around it; a lower-case one built, extended or handed on; a member read from an array that holds
  a namespace; and in the text scan `this.<Name>` inside a function and a member of a function's or a
  tag's return value. Before, such a member counted only where the script itself used it as a class
  (B-259), so a class taken as a plain value and built by code the analyzer does not follow ran as a
  read. B-259's counting stays as it was, a lower-case global read from included: the change only
  adds refusals. A record's members are no exception in a script that writes or declares a record class's name,
  and a write by a name the analyzer cannot read on a value it cannot type leaves no data function
  trusted. Data stays a read: a comparison, a string, a log call, a test, `length`, an
  ECMAScript method called directly on the member, the script's own result, a lower-case method's
  call (`tx.commit()`), a lower-case field of a record (not of a tag's value, FIX-108), parsed data
  and the run's parameters handed on, and a member the script's own class gives itself (FIX-110).
- `TableUtils.drop()`, `dropAndClean()` and `dropTableAndExtensions()`, which permanently delete a
  table and its data and which no rollback context covers, are `WRITE-SCHEMA` (tier X): they were
  read as reads, so a script that dropped a table ran without a flag, on a protected profile too.
  They now need `--allow WRITE-SCHEMA` and are refused on a protected profile whatever the flags,
  its dry run with `--allow-protected` included, in the forms the analyzer sees (SECURITY.md,
  Analyzer limits): on the class, an alias, `global.TableUtils`, a computed member of `global`, a
  computed method name, an instance a helper returns, and in the text scan of a script that does
  not parse, which reports `WRITE-SCHEMA` where it finds a drop's name as a member, a key or a bare
  word, called or not (not in a plain string); any other `TableUtils` method whose name starts with
  `drop` is `WRITE-SCHEMA` too. A drop used as a tag
  (FIX-070), or run through `.call`, `.apply`, `.bind`, `Reflect.apply` or a variable it is kept in,
  is judged as its call, and one kept where the analyzer does not follow it is that drop where it is
  taken (FIX-106). One taken without a call in a form no run the analyzer reads follows (by
  destructuring, by reflection, among members handed out at once, or by its bare name inside
  `with`) is `EXEC-DYNAMIC-MEMBER` (tier X) alone, which `--allow EXEC-DYNAMIC-MEMBER` unlocks
  without `WRITE-SCHEMA` and without a table (SECURITY.md, Analyzer limits). A drop reached through
  a route the analyzer does not follow (a copy of members by a computed key, a prototype setter or
  member copy reached indirectly, a value thrown and caught, an instance of
  another catalogued class whose global the script replaced through `global` itself or a property
  definer, or whose prototype it changed: assigned, re-chained, or given another class's members)
  gets no finding and runs as a read, on a protected profile too; one whose class the script
  replaced through top-level `this` or an alias of the global object is `EXEC-DYNAMIC-MEMBER` alone
  (through `globalThis`, no server-side global, `CORR-UNDEFINED-VAR` blocks it too; SECURITY.md,
  Analyzer limits). The finding's `table` names the table from the method's literal
  argument, or else from the constructor's, and is absent when the analyzer cannot resolve it. `TableUtils`'s documented reads (`getTables()`, `tableExists()`, …) stay reads. `TableUtils`
  is an open class: a script can replace the class, its prototype or an instance's prototype, so a
  method none of its rows matches is looked up by its name, as on a value the analyzer cannot type,
  and a record or never-list write through such a value is refused as before (a record write found
  so has no table, so it is `WRITE-UNRESOLVED-TABLE` too, B-036); a member of a catalogued class's
  prototype is the class's method where the class lists it, is looked up by its name where it does
  not, and may be any of the class's methods or anything else where it is not named (a rest
  element, `Object.values`), so a drop of it taken without a call is judged wherever it is kept,
  in the forms the analyzer sees. The never list, now version 6, gains `NEVER-TABLEUTILS-DROP`, a row
  of scope `frame` that names the drops with B-259's `calls` matcher (`tableutils.drop*`); a call
  pattern whose class starts with `global.` or ends in `.prototype` is refused when the list loads,
  since the call it would match never has one. The row applies inside a story frame only, which no
  command opens yet, and B-947 applies it; outside a frame the drop keeps its tier X. The never list's table rows count record writes,
  so a drop of a listed table is `WRITE-SCHEMA`, not a never-list refusal (SECURITY.md, the never
  list; B-035, OD-53 I4-U4).
- A method taken by destructuring is judged as one taken without a call, for every catalogued
  method with a rule: before, no tier rule followed it, so a drop, a `setProperty`, a
  `GlideProperties.set` or a record's write taken that way ran as a read at the ES2021 level, on a
  protected profile too. From a value the analyzer types it is `EXEC-DYNAMIC-MEMBER` (tier X) where
  the pattern takes it (renamed, with a default, by an assignment), and so is a member of such a
  value whose class has such a method under a key the analyzer cannot resolve, by a rest element,
  or handed out by `Object.values` or `Object.entries`; from a value it cannot type or does not see
  (a parameter, a loop head, a catch clause, a member or element of another pattern's value), once
  the variable is called, passed on, stored or returned. Such a value's method taken into a variable
  counts the same way, and at once when it is kept anywhere else: it counted only once the variable
  was called, so one passed on, aliased, handed to a callback or kept in an object ran as a read, on
  a protected profile too. A member of data (`JSON.parse`'s value, `A4S.params`) counts as any
  other, since a script can store a platform object there. Not counted so, in a script that names
  none of the row's classes: a word only a prefix row matches (`dropdown`, `activated`, `flushed`)
  kept anywhere but a variable, and one only the `drop*` row matches handed straight to a function
  (`rows.push(field.dropdown)`). An
  object whose prototype or members come from another value may be any object, in the forms the
  analyzer sees (a `__proto__` key, a spread, a variable given to `Object.setPrototypeOf` or
  `Object.assign` directly), so its methods are looked up by their names, as `Object.create`'s are;
  before, a write or a drop through it ran as a read. A copy by a computed key, and a setter or
  copy function reached indirectly, are not seen (SECURITY.md, Analyzer limits; B-035); a copy by
  a property descriptor, and a member read by reflection with a literal key, are read as the
  member (FIX-112).

## [0.1.0] - 2026-12-12

First working version. Never published to npm and never tagged.

### Added

- `run`: signs in through `login.do`, posts the script to Scripts - Background
  (`sys.scripts.do`) and prints one JSON document with the returned value, logs and errors.
  Nothing is installed on the instance.
- Several instances, one profile file each, with a protected flag and explicit selection.
- A local run history.
- Instance knowledge: `discover` pages through the scope, table, dictionary, choice and code
  tables and stores them locally; `kb table` and `kb search` read them.
- The agent guide `agent/SKILL.md`, printed by `ai-4-snow guide`.
