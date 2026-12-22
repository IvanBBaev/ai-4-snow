// B-292: the literals that identify a person in a kept condition, and the contacts in the journal's script (src/mask/person-fields.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseEncodedQuery as parse } from "../build/analyzer/encoded-query.js";
import { ANY_FIELD, EVERY_FIELD, MASK_VERSION, maskColumn, maskContacts, maskPersons, maskScript, PersonDictionary, phoneRuleOn } from "../build/mask/index.js";
import { random } from "./support/edit-corpus.mjs";

const P = "[REDACTED:person]";
const ID = "0123456789abcdef0123456789abcdef";

/** task ← incident, a user table with a child, and a ci with a name of its own. */
function dictionary() {
  const d = new PersonDictionary();
  const tables = { task: "", incident: "task", sys_user: "", u_employee: "sys_user", cmdb_ci: "", u_contact: "" };
  for (const [name, parent] of Object.entries(tables)) d.addTable(name, parent);
  for (const [table, field, type, reference = ""] of [
    ["task", "active", "boolean"],
    ["task", "priority", "integer"],
    ["task", "short_description", "string"],
    ["task", "assigned_to", "reference", "sys_user"],
    ["task", "parent", "reference", "task"],
    ["task", "cmdb_ci", "reference", "cmdb_ci"],
    ["task", "sys_created_by", "string"],
    ["incident", "caller_id", "reference", "sys_user"],
    ["incident", "u_employee", "reference", "u_employee"],
    ["incident", "u_contact", "reference", "u_contact"],
    ["incident", "u_reach", "email"],
    ["incident", "u_call", "ph_number"],
    ["incident", "u_watch", "glide_list", "sys_user"],
    ["incident", "u_display_name", "string"],
    ["sys_user", "name", "string"],
    ["sys_user", "user_name", "string"],
    ["sys_user", "title", "string"],
    ["sys_user", "active", "boolean"],
    ["cmdb_ci", "name", "string"],
    ["u_contact", "email", "email"],
    ["u_contact", "name", "string"],
  ])
    d.addField(table, field, type, reference);
  return d;
}
const DICTIONARY = dictionary();
const mask = (kind, text, table = "incident", fields = DICTIONARY) => maskPersons(kind, text, { table, fields, parse });
const query = (text, table, fields) => mask("query", text, table, fields);
const terms = (text) => parse(text).groups.map((g) => g.terms.map((t) => [t.field?.name, t.operator]));

test("a literal compared with a person's field is masked; the terms, the fields and the operators are the same before and after", () => {
  const cases = {
    "caller_id.email=jane@example.com^active=true": `caller_id.email=${P}^active=true`,
    "u_reachENDSWITHexample.com": `u_reachENDSWITH${P}`,
    "u_call=+1 555 010 0199^ORu_callISEMPTY": `u_call=${P}^ORu_callISEMPTY`,
    "assigned_to.name=Jane Doe^ORassigned_to.title=Manager": `assigned_to.name=${P}^ORassigned_to.title=${P}`,
    caller_idLIKEJane: `caller_idLIKE${P}`,
    "u_watchLIKEjane@example.com": `u_watchLIKE${P}`,
    "u_employee.name=Jane^NQpriority=1": `u_employee.name=${P}^NQpriority=1`,
    "u_contact.email=jane@example.com^u_contact.name=Main desk": `u_contact.email=${P}^u_contact.name=Main desk`,
    "parent.ref_incident.caller_id.user_name=jane.doe": `parent.ref_incident.caller_id.user_name=${P}`,
    "sys_created_by=jane.doe": `sys_created_by=${P}`,
    "caller_id.name=Jane^^Doe^active=true": `caller_id.name=${P}^active=true`,
    "123TEXTQUERY321=Jane Doe^active=true": `123TEXTQUERY321=${P}^active=true`,
    "caller_id.nameBETWEENJane@June": `caller_id.nameBETWEEN${P}`,
    "u_reachBETWEENjavascript:'jane'@javascript:'june'": `u_reachBETWEENjavascript:'${P}'@javascript:'${P}'`,
    "prioritySTARTSWITHsee javascript:x()": `prioritySTARTSWITH${P}`,
    // An address is nobody else's, whatever the field.
    "short_descriptionLIKEask jane@example.com first": `short_descriptionLIKEask ${P} first`,
  };
  for (const [text, want] of Object.entries(cases)) {
    assert.equal(query(text), want, text);
    assert.deepEqual(terms(want), terms(text), text);
  }
  assert.equal(query("name=Jane Doe^active=true", "sys_user"), `name=${P}^active=true`);
  assert.equal(query("name=Jane Doe^title=Manager", "u_employee"), `name=${P}^title=Manager`, "a child of the user table has its name fields");
});

test("what identifies nobody stays: sys_ids, true and false, choice values, other fields' names, field comparisons, order and relative dates", () => {
  for (const text of [
    "",
    `assigned_to=${ID}`,
    `caller_idIN${ID},${ID.replace("0", "f")}^caller_id.active=true`,
    "caller_id.emailISNOTEMPTY^active=true^ORDERBYcaller_id.name^GROUPBYassigned_to",
    "cmdb_ci.name=db01^priorityIN1,2^short_descriptionLIKEurgent",
    "u_display_name=Printer",
    "caller_idSAMEASassigned_to",
    "caller_id=javascript:gs.getUserID()^sys_updated_on>javascript:gs.daysAgoStart(7)",
    "sys_created_onBETWEENjavascript:gs.daysAgoStart(30)@javascript:gs.daysAgoEnd(0)^active=true",
    "sys_created_onBETWEEN2026-01-01@javascript:gs.dateGenerate('2026-01-31','23:59:59')",
    "assigned_toDYNAMIC0123456789abcdef0123456789abcdef",
    "javascript:'assigned_to=' + gs.getUserID() + '^active=true'",
    "state=1^EQ",
    "caller_id.email=[REDACTED:secret]",
  ])
    assert.equal(query(text), text);
});

test("an IN list is masked by its parts, so sys_ids between names stay", () => {
  assert.equal(query(`caller_idIN${ID},Jane Doe,June^active=true`), `caller_idIN${ID},${P},${P}^active=true`);
  assert.equal(query("caller_id.user_nameNOT INjane.doe,june.roe"), `caller_id.user_nameNOT IN${P},${P}`);
});

test("a field the dictionary does not know counts by its name, and so does every field without a table", () => {
  for (const field of ["email", "phone", "mobile", "name", "first_name", "last_name", "user_name", "u_email", "u_work_phone", "u_name"])
    for (const path of [field, `u_other.${field}`]) assert.equal(query(`${path}=Jane^active=true`, "u_unknown"), `${path}=${P}^active=true`, path);
  for (const field of ["number", "u_filename", "u_table_name", "u_emailed", "state"]) assert.equal(query(`${field}=abc`, "u_unknown"), `${field}=abc`, field);
  // A name that is a person's field on another table counts where the field is not known.
  assert.equal(query("caller_id=Jane^u_reach=x", "u_unknown"), `caller_id=${P}^u_reach=${P}`);
  assert.equal(query("email=jane", "incident", new PersonDictionary()), `email=${P}`, "no dictionary");
});

test("a condition the parser cannot read is masked whole (OD-66 E6-Q10), and stays so", () => {
  for (const text of [
    "active",
    "Caller=Jane",
    "caller_id.name==Jane",
    "^ORstate=1",
    "RLQUERYsys_user_grmember.user,>=1^name=Jane",
    "javascript:gs.(",
    "just words",
  ]) {
    const masked = query(text);
    assert.ok(masked === P || masked === `javascript:${P}`, `${text} → ${masked}`);
    assert.equal(query(masked), masked);
  }
});

test("a masked query that the parser then reads with an error, or with another field, operator or number of terms, is masked whole", () => {
  const text = "caller_id.name=Jane^active=true";
  const read = parse(text);
  const [group] = read.groups;
  const reading = (after) => maskPersons("query", text, { table: "incident", fields: DICTIONARY, parse: (q) => (q.includes(P) ? after : parse(q)) });
  assert.equal(reading(read), `caller_id.name=${P}^active=true`);
  for (const after of [
    { ...read, errors: ["?"] },
    { ...read, labels: ["?"] },
    { ...read, groups: [{ ...group, terms: group.terms.slice(1) }] },
    { ...read, groups: [{ ...group, terms: group.terms.map((term) => ({ ...term, operator: "LIKE" })) }] },
    { ...read, groups: [{ ...group, terms: group.terms.map((term) => ({ ...term, field: { path: ["active"] } })) }] },
  ])
    assert.equal(reading(after), P);
});

test("a related-list query is read on its own table", () => {
  const text = (value) => `RLQUERYsys_user_has_role.user,>=1^user.name=${value}^active=true^ENDRLQUERY^priority=1`;
  const d = dictionary();
  d.addField("sys_user_has_role", "user", "reference", "sys_user");
  assert.equal(query(text("Jane"), "incident", d), text(P));
  assert.equal(query("RLQUERY?^user.name=Jane^ENDRLQUERY"), P, "a head of another form");
});

test("a condition in JavaScript keeps its code; the literals compared with a person's field and the addresses go", () => {
  const cases = {
    "current.caller_id.email == 'jane@example.com' && current.active": `current.caller_id.email == '${P}' && current.active`,
    "'Jane' != current.assigned_to.name.toString()": `'${P}' != current.assigned_to.name.toString()`,
    "current.caller_id.getDisplayValue().indexOf('Jane') > -1": `current.caller_id.getDisplayValue().indexOf('${P}') > -1`,
    "current.getValue('u_reach') == \"x\"": `current.getValue('u_reach') == "${P}"`,
    "gs.getUserName() == 'jane.doe' || gs.hasRole('itil')": `gs.getUserName() == '${P}' || gs.hasRole('itil')`,
    "gr.addQuery('u_reach', 'CONTAINS', 'jane')": `gr.addQuery('u_reach', 'CONTAINS', '${P}')`,
    "gr.addEncodedQuery('caller_id.name=Jane^active=true')": `gr.addEncodedQuery('caller_id.name=${P}^active=true')`,
    "gr.addEncodedQuery('^u_reach=' + 'jane')": `gr.addEncodedQuery('^u_reach=' + '${P}')`,
    "check('jane@' + 'example.com')": `check('${P}' + '${P}')`,
    "/jane@example\\.com/.test(x)": `/${P}/.test(x)`,
    // Whatever stands between the field and the literal, and on whichever side.
    "gs.getUserDisplayName() == 'Jane Doe'": `gs.getUserDisplayName() == '${P}'`,
    "gs.getUser().getFullName() == 'Jane Doe' || gs.getUser().hasRole('itil')": `gs.getUser().getFullName() == '${P}' || gs.getUser().hasRole('itil')`,
    "current.caller_id.name.split(' ')[0] === 'Jane'": `current.caller_id.name.split(' ')[0] === '${P}'`,
    "/^jane\\s/i.test(current.caller_id.name)": `/${P}/i.test(current.caller_id.name)`,
    "current.caller_id.name.replace(/\\s+/g, '') == ('Jane' + `Doe`)": `current.caller_id.name.replace(/\\s+/g, '') == ('${P}' + \`${P}\`)`,
    "current[field] == 'Jane'": `current[field] == '${P}'`,
    "current.getValue(field) == 'Jane'": `current.getValue(field) == '${P}'`,
    "g_user.getTitle() == 'Jane' || g_user.hasRole('itil')": `g_user.getTitle() == '${P}' || g_user.hasRole('itil')`,
    "g_user['title'] == 'Jane'": `g_user['title'] == '${P}'`,
    "gs.getUser().getCompany() == 'Jane'": `gs.getUser().getCompany() == '${P}'`,
    "current['caller_id']['name'] == 'Jane'": `current['caller_id']['name'] == '${P}'`,
    "gs.getProperty('x_acme.owner_email') == 'jane'": `gs.getProperty('x_acme.owner_email') == '${P}'`,
    "current.assigned_to.name == 'Jane' /* Jane */ && current.state == 2": `current.assigned_to.name == '${P}' /*${P}*/ && current.state == 2`,
    "current.caller_id.name || 'Jane'": `current.caller_id.name || '${P}'`,
    // A construct that is not known: nothing says where the person's value goes.
    "new ArrayUtil().contains(['jane.doe'], gs.getUserName()) && gs.hasRole('itil')": `new ArrayUtil().contains(['${P}'], gs.getUserName()) && gs.hasRole('itil')`,
    "var n = current.caller_id.name; n == 'Jane' && current.getValue('category') == 'hw'": `var n = current.caller_id.name; n == '${P}' && current.getValue('category') == '${P}'`,
    "var gr = new GlideRecord('sys_user'); gr.get('jane'); gr.title == 'x'": `var gr = new GlideRecord('sys_user'); gr.get('${P}'); gr.title == '${P}'`,
    "gs.getUserName(); current.category == 'Jane'": `gs.getUserName(); current.category == '${P}'`,
    "if (gs.getUserName()) current.category == 'Jane'": `if (gs.getUserName()) current.category == '${P}'`,
    "check() == 'Jane' && !gs.getUserName()": `check() == '${P}' && !gs.getUserName()`,
    "n == 'Jane' && !gs.getUserName()": `n == '${P}' && !gs.getUserName()`,
    [`current${".parent".repeat(40)}.category == 'Jane' && !gs.getUserName()`]: `current${".parent".repeat(40)}.category == '${P}' && !gs.getUserName()`,
    // No marker can stand for a number or for an object's key.
    "current.u_call == 5550100199": P,
    "current.u_call == -5550100199": P,
    "[5550100199n].indexOf(current.u_call) > -1": P,
    "var n = current.u_call; n == 5550100199": P,
    "({ jane: 1 })[gs.getUserName()] == 1": P,
    "current.caller_id.name ==": P,
  };
  for (const [text, want] of Object.entries(cases)) assert.equal(mask("script", text), want, text);
  for (const text of [
    "gs.hasRole('itil') && current.state == 7",
    `current.assigned_to == '${ID}' || current.assigned_to == gs.getUserID()`,
    "current.cmdb_ci.name == 'db01' && current.isNewRecord()",
    "gs.getProperty('x_acme.name') == 'on'",
    "!current.active",
    "gs.hasRole('itil') && current.caller_id == gs.getUserID() && current.getValue('category') == 'hw' && current.opened_at > '2026-01-01'",
    "current.category.toString().match(/^hard/) && new x_acme.Utils().can(current, 'close')",
    "JSUtil.notNil(current.assigned_to) && current.category == 'hw'",
    "current.assigned_to.nil() || current.assigned_to.changes() && current.state.changesTo(6)",
  ])
    assert.equal(mask("script", text), text);
});

test("a script that gives what a person's field is compared with keeps the names of fields, tables and properties only", () => {
  for (const [script, want] of Object.entries({
    "getUser('jdoe')": `getUser('${P}')`,
    "var u='Jane Doe'; u": `var u='${P}'; u`,
    "(function () { return 'Jane'; })()": `(function () { return '${P}'; })()`,
    "gs.hasRole('jane') ? gs.getUserID() : `Jane`": `gs.hasRole('${P}') ? gs.getUserID() : \`${P}\``,
    "gs.getProperty('x_acme.approver', 'jane')": `gs.getProperty('x_acme.approver', '${P}')`,
    "users.get('jane', 1)": `users.get('${P}', 1)`,
    "var g = new GlideRecord('sys_user'); g.addEncodedQuery('name=Jane'); g.addQuery('title', 'x'); g.getValue('user_name')": `var g = new GlideRecord('sys_user'); g.addEncodedQuery('name=${P}'); g.addQuery('title', '${P}'); g.getValue('user_name')`,
    "list.jane /* Jane */": `list.jane /*${P}*/`,
    "lookup(5550100199)": P,
  }))
    for (const fields of [DICTIONARY, EVERY_FIELD, ANY_FIELD]) {
      const text = `caller_id.name=javascript:${script}`;
      const masked = query(text, "incident", fields);
      assert.equal(masked, `caller_id.name=javascript:${want}`, text);
      assert.equal(query(masked, "incident", fields), masked);
    }
});

test("a qualifier in JavaScript keeps the parts of its query, with their values masked by their fields", () => {
  for (const [script, want] of Object.entries({
    "var u = gs.getUserID(); 'assigned_to=' + u + '^state!=7'": undefined,
    "`company=${current.caller_id.company}^active=true`": undefined,
    "current.caller_id.nil() ? 'active=true' : 'sys_idIN' + ids + '^EQ'": undefined,
    "var u = gs.getUserID(); 'caller_id.name=Jane^state=7^ORmanager=' + u": `var u = gs.getUserID(); 'caller_id.name=${P}^state=7^ORmanager=' + u`,
    "var u = gs.getUserID(); var n = 'Jane'; 'name=' + n": `var u = gs.getUserID(); var n = '${P}'; 'name=' + n`,
    "gs.getUserName() == 'state=jane' ? 'active=true' : ''": `gs.getUserName() == '${P}' ? 'active=true' : ''`,
  }))
    assert.equal(query(`javascript:${script}`), `javascript:${want ?? script}`);
});

/** Conditions made of parts, with the literals that a person is in and the parts that are nobody's. */
function scripted(rand) {
  const people = [];
  const person = () => people[people.push(`Jane${people.length}${rand.pick([" Doe", ".doe", ""])}`) - 1];
  const quoted = () => {
    const text = person();
    return rand.pick([`'${text}'`, `"${text}"`, `\`${text}\``, `'${text.slice(0, 5)}' + '${text.slice(5)}'`, `(x ? '${text}' : '')`, `['${text}'][0]`]);
  };
  const value = () => {
    const base = rand.pick([
      ...[
        "current.caller_id",
        "current.caller_id.name",
        "previous.assigned_to.title",
        "current.getValue('caller_id')",
        "current.caller_id.getRefRecord().email",
      ],
      ...["gs.getUserName()", "gs.getUserDisplayName()", "gs.getUser().getFullName()", "gs.getUser().getDisplayName()", "g_user.lastName", "current.u_reach"],
      ...["userName", "user.getFullName()", "current[field]"],
    ]);
    const method = rand.pick([
      ...Array(4).fill(""),
      ".toString()",
      ".substring(0, 4)",
      ".split(' ')[0]",
      ".replace(/-/g, '')",
      ".toLowerCase().trim()",
      ".unknown()",
    ]);
    return `${base}${method}`;
  };
  const ofPerson = () =>
    rand.pick([
      () => `${value()} ${rand.pick(["==", "!=", "===", "<"])} ${quoted()}`,
      () => `${quoted().replace(/^(.* \+ .*)$/, "($1)")} == ${value()}`,
      () => `${value()}.${rand.pick(["indexOf", "startsWith", "equals", "localeCompare", "changesTo", "anything"])}(${quoted()}) > -1`,
      () => `/^${person()}$/i.test(${value()})`,
      () => `${value()}.match(/${person()}/)`,
      () => `['x', ${quoted()}].indexOf(${value()}) >= 0`,
      () => `new ArrayUtil().contains([${quoted()}], ${value()})`,
      () => `check(${value()}, ${quoted()})`,
      () => `(${value()} + ' ' + x) == ${quoted()}`,
      () => `(function (a) { return a == ${quoted()}; })(${value()})`,
      () => `[${quoted()}].some(function (n) { return n == ${value()}; })`,
      () => `isOneOf({ list: ${quoted()} }.list, ${value()})`,
    ])();
  const ofNobody = () =>
    rand.pick([
      ...["current.state == 3", "gs.hasRole('itil')", "current.category == 'hardware'", "current.isNewRecord()", "!current.active", "current.canWrite()"],
      ...["gs.getUser().isMemberOf('Service Desk')", "current.getValue('category').indexOf('soft') == 0", "['1', '2'].indexOf(current.state.toString()) > -1"],
      ...[
        "gs.getProperty('x_acme.mode', 'full') == 'full'",
        "/^INC\\d+/.test(current.number)",
        "previous.state.changesFrom(2)",
        "current.short_description.length > 80",
      ],
    ]);
  const parts = Array.from({ length: 1 + rand.below(4) }, () => (rand.below(2) ? { text: ofPerson() } : { text: ofNobody(), nobody: true }));
  const joint = () => rand.pick([" && ", " || ", " && !"]);
  const text = parts.map(({ text: part }, n) => (n ? joint() : "") + `(${part})`).join("");
  return { text, people, nobody: parts.filter((part) => part.nobody).map((part) => part.text), only: parts.every((part) => part.nobody) };
}
/** What person-code.ts does not know by name, in the parts above. */
const UNKNOWN = /\bx\b|user\.|userName|\[field\]|unknown|anything|ArrayUtil|check|function|isOneOf|g_user\.lastName/;

test("property: no literal of a person is left in a condition, whatever its form; a condition that names no person stays as it is, and so does such a part beside known ones", () => {
  const rand = random(2920);
  const seen = { nobody: 0, beside: 0, unknown: 0 };
  for (let n = 0; n < 6000; n++) {
    const { text, people, nobody, only } = scripted(rand);
    const masked = mask("script", text);
    if (only) {
      seen.nobody++;
      assert.equal(masked, text);
      continue;
    }
    assert.doesNotMatch(masked, /Jane|doe/i, text);
    assert.equal(mask("script", masked), masked, text);
    if (UNKNOWN.test(text)) seen.unknown++;
    else if (nobody.length && masked !== P) {
      seen.beside++;
      for (const part of nobody) assert.ok(masked.includes(`(${part})`), `${text}\n→ ${masked}`);
    }
    // The same text as the value of a person's field, and as kb reads it without a dictionary.
    for (const fields of [DICTIONARY, EVERY_FIELD, ANY_FIELD]) {
      assert.doesNotMatch(query(`caller_id.name=javascript:${text}`, "incident", fields), /Jane|doe/i, text);
      assert.doesNotMatch(mask("script", text, "incident", fields), /Jane|doe/i, text);
    }
    assert.ok(people.length > 0);
  }
  assert.ok(Math.min(...Object.values(seen)) > 100, JSON.stringify(seen));
});

/** Scripts that build an encoded query with a term on `field`, and the literals of the value it is compared with. */
function builtQuery(rand, field) {
  const values = [];
  const word = () => values[values.push(`Kim${values.length}${rand.pick(["", " Roe", ".roe"])}`) - 1];
  const operator = rand.pick(["=", "!=", "LIKE", "STARTSWITH", "ENDSWITH", "IN", "NOT IN", "CHANGESTO"]);
  const lead = rand.pick(["", "", "active=true^", "^", "^OR", "state=7^NQ", "active=true^ORDERBYnumber^"]);
  const tail = rand.pick(["", "", "^active=true", "^ORstate=3"]);
  const head = `${lead}${field}${operator}`;
  const cut = lead.length + 1 + rand.below(field.length - 1);
  const value = () =>
    rand.pick([
      () => `'${word()}'`,
      () => `(gs.hasRole('itil') ? '${word()}' : '')`,
      () => `(gs.hasRole('itil') ? '' : '${word()}')`,
      () => `(gs.hasRole('itil') && '${word()}')`,
      () => `String('${word()}')`,
      () => `'${word()}'.toLowerCase()`,
      () => `'${word()}'.split(' ')[0]`,
      () => `['${word()}', '${word()}'].join(',')`,
      () => `['${word()}', '${word()}'][0]`,
      () => `\`\${a ? '${word()}' : "${word()}"}\``,
      () => `(a || '${word()}')`,
      () => `lookup('${word()}')`,
      () => `(function () { return '${word()}'; })()`,
    ])();
  const ways = [
    () => `'${head}' + ${value()} + '${tail}'`,
    () => `\`${head}\${${value()}}${tail}\``,
    () => `'${head}'.concat(${value()}, '${tail}')`,
    () => `['${head}', ${value()}].join('')`,
    () => `['active=true', '${head}' + ${value()}].join('^')`,
    () => `String('${head}') + ${value()}`,
    () => `(gs.hasRole('itil') ? '${head}' : 'active=true^${field}${operator}') + ${value()}`,
    () => `'${head.slice(0, cut)}' + '${head.slice(cut)}' + ${value()}`,
    () => `'${lead}${field}' + (a ? '=' : '!=') + ${value()}`,
    () => `var v = ${value()}; '${head}' + v + '${tail}'`,
    () => `var q = '${head}'; q += ${value()}; q += '${tail}'; q`,
    () => `var q = '${head.slice(0, cut)}'; q += '${head.slice(cut)}'; q = q + ${value()}; q`,
    () => `var q = []; q.push('${head}' + ${value()}); q.join('^')`,
    () => `var g = new GlideRecord('incident'); g.addEncodedQuery('${head}' + ${value()}); g.getUniqueValue()`,
    () => `var g = new GlideRecord('incident'); var v = ${value()}; g.addEncodedQuery('${head}' + v); g.getUniqueValue()`,
    () => `var g = new GlideRecord('incident'); var v = ${value()}; g.addQuery('${field}', v); g.getUniqueValue()`,
    () => `'RLQUERYincident.parent,>=1^${field}${operator}' + ${value()} + '^ENDRLQUERY'`,
  ];
  // Another text brings the `^` before OR and NQ, or the start of the field's name.
  const joint = rand.pick(["OR", "NQ"]);
  ways.push(
    () => `var q = 'state=1^'; q += '${joint}${field}${operator}' + ${value()}; q`,
    () => `var a = ['state=1']; a.push('${joint}${field}${operator}${word()}'); a.join('^')`,
    () => `'state=1^' + gs.getProperty('x.part') + '${joint}${field}${operator}' + ${value()}`,
    () => `var q = '${head.slice(0, cut)}'; q += '${head.slice(cut)}${word()}${tail}'; q`,
    () => `var q = ['${head.slice(0, cut)}']; q.push('${head.slice(cut)}${word()}${tail}'); q.join('')`,
  );
  // The field is in a variable, or is one of two: which one it is only the script knows.
  const unknownField = [
    () => `var f = '${field}'; f + '${operator}' + ${value()}`,
    () => `var f = '${field}', o = '${operator}', v = ${value()}; f + o + v`,
    () => `var q = '${lead}${field}'; q += '${operator}'; q += ${value()}; q`,
    () => `(a ? '${field}' : 'state') + '${operator}' + ${value()}`,
    () => `var f = '${field}'; var g = new GlideRecord('incident'); g.addQuery(f, ${value()}); g.getUniqueValue()`,
  ];
  return { known: () => rand.pick(ways)(), unknownField: () => rand.pick(unknownField)(), values };
}

test("property: a script that builds a query keeps no literal of the value that a person's field is compared with, whatever joins them; a query on other fields stays as it is", () => {
  const rand = random(2921);
  const masks = [DICTIONARY, EVERY_FIELD, ANY_FIELD];
  for (let n = 0; n < 8000; n++) {
    const field = rand.pick(["caller_id.name", "caller_id", "assigned_to.title", "user_name", "u_reach", "caller_id.email", "u_other.email", "sys_created_by"]);
    const built = builtQuery(rand, field);
    const text = `javascript:${rand.below(4) ? built.known() : built.unknownField()}`;
    for (const fields of masks) {
      const masked = query(text, "incident", fields);
      assert.ok(built.values.length > 0 && !/kim|roe/i.test(masked), `${text}\n→ ${masked}`);
      assert.equal(query(masked, "incident", fields), masked, text);
    }
    assert.doesNotMatch(query(text, "", ANY_FIELD), /kim|roe/i, text);
    const other = `javascript:${builtQuery(rand, rand.pick(["state", "category", "priority", "parent.state", "cmdb_ci.u_rack"])).known()}`;
    assert.equal(query(other), other);
  }
});

test("a script that builds a query: the parts of it that are no value stay where each reads by itself", () => {
  for (const [script, want] of Object.entries({
    "'caller_id.name=' + (gs.hasRole('itil') ? 'Jane Doe' : '')": `'caller_id.name=' + (gs.hasRole('itil') ? '${P}' : '')`,
    "`user_name=${a ? 'jdoe' : 'x'}`": `\`user_name=\${a ? '${P}' : '${P}'}\``,
    "var q='user_name='; q += 'jdoe'; q": `var q='user_name='; q += '${P}'; q`,
    "var f = 'caller_id.name', o = '=', n = 'Jane'; f + o + n": `var f = '${P}', o = '=', n = '${P}'; f + o + n`,
    "'assigned_to=' + gs.getUserID() + '^category=hw^state=' + String('3')": `'assigned_to=' + gs.getUserID() + '^category=hw^state=' + String('${P}')`,
    // A value that reads as a part of a query itself is a value where one is open.
    "'caller_id.name=' + (a ? 'state=jane' : '')": `'caller_id.name=' + (a ? '${P}' : '')`,
    "['caller_id=' + gs.getUserID(), 'active=true'].join('^')": undefined,
    "current.caller_id.name + String('x') + ['y'][0]": `current.caller_id.name + String('${P}') + ['${P}'][0]`,
    "`${String('x')} ${gs.getUserName()}`": `\`\${String('${P}')} \${gs.getUserName()}\``,
    "'caller_idISNOTEMPTY^category=' + String('hw')": undefined,
    "'123TEXTQUERY321=' + String('jane')": `'${P}' + String('${P}')`,
    "'RLQUERYsys_user.manager,>=1^name=Jane^ENDRLQUERY'": `'${P}'`,
    [`(${"abcdefghi".split("").join(" || ")}) + String('x')`]: `(${"abcdefghi".split("").join(" || ")}) + String('${P}')`,
    "(a ? 'active=true^' : '') + 'category=' + String('hw')": undefined,
    "var q = 'active=true^'; q + 'category=hardware'": undefined,
    // The parts of a field's name are read together, through what gives a text back as it is.
    "String('category') + '=' + String('hw')": undefined,
    "'category'.concat('=') + String('hw')": undefined,
    "'category'.toString() + '=' + String('hw')": undefined,
    "['category', '='].join('') + String('hw')": undefined,
    "'caller_id' + (gs.hasRole('itil') ? '' : '=') + String('Jane')": `'${P}' + (gs.hasRole('itil') ? '' : '=') + String('${P}')`,
    "'caller_'.concat('id') + '=' + String('42')": `'${P}'.concat('${P}') + '=' + String('${P}')`,
    "['caller', 'id'].join('_') + '=' + String('42')": `['${P}', '${P}'].join('_') + '=' + String('${P}')`,
    // The field or the operator is one that only the script knows.
    "'caller_id.name' + gs.getProperty('x.op') + String('Jane')": `'${P}' + gs.getProperty('x.op') + String('${P}')`,
    "gs.getProperty('x.f') + '=' + String('Jane')": `gs.getProperty('x.f') + '=' + String('${P}')`,
    "gs.getProperty('x.f') + 'name=' + String('Jane')": `gs.getProperty('x.f') + '${P}' + String('${P}')`,
    "(gs.hasRole('a') ? 'caller' : 'state') + (gs.hasRole('b') ? '_x' : '_id') + '=' + String('Jane')": `(gs.hasRole('a') ? '${P}' : '${P}') + (gs.hasRole('b') ? '${P}' : '${P}') + '=' + String('${P}')`,
    "var q='state=1^'; q += 'ORcaller_id.name=Jane'; q": `var q='state=1^'; q += 'ORcaller_id.name=${P}'; q`,
    "'state=1^' + gs.getProperty('x') + 'ORcaller_id.name=Jane'": `'state=1^' + gs.getProperty('x') + '${P}'`,
    "'state=1^' + gs.getProperty('x') + 'ORcategory=hw^NQstate=2'": undefined,
    "[x, 'ORuser_name=jdoe'].join('')": `[x, '${P}'].join('')`,
    "`${x}${'ORuser_name=jdoe'}`": `\`\${x}\${'${P}'}\``,
    "`${x}` + 'ORuser_name=jdoe'": `\`\${x}\` + '${P}'`,
    "'state=1^' + x + 'OR' + 'caller_id.name=Jane'": `'state=1^' + x + '${P}' + '${P}'`,
    "'state=1^' + x + 'ORcategory=hw'": undefined,
    "var q='caller_id.'; q += 'title=Jane'; q": `var q='${P}'; q += '${P}'; q`,
    "x + '.title=Jane'": `x + '${P}'`,
    "x + '.' + 'title=Jane'": `x + '.' + '${P}'`,
    "var q='parent.'; q += 'title=x'; q": undefined,
    "path.add('.name=Jane')": `path.add('${P}')`,
    "var q='parent.', s='open'; q += 'title=x'; q": `var q='${P}', s='${P}'; q += '${P}'; q`,
    "var q='active=true^'; q += 'category=hw'; q += 'state=1'; q + '^assigned_to=' + gs.getUserID()": undefined,
    "var a = 'assig', b = 'ned_'; a + b + 'to=' + String('Jane')": `var a = '${P}', b = '${P}'; a + b + '${P}' + String('${P}')`,
    "'RLQUERYincident.parent,>=1^state=' + String('x') + '^ENDRLQUERY'": undefined,
    "'RLQUERYincident.parent,>=1^RLQUERYincident.parent,>=1^state=' + String('x') + '^ENDRLQUERY'": `'${P}' + String('${P}') + '${P}'`,
  }))
    assert.equal(query(`javascript:${script}`), `javascript:${want ?? script}`);
});

test("the current record as a whole is a person on a table of users, and may be one where the table is not one", () => {
  for (const text of [
    "current.getDisplayValue() == 'Jane'",
    "'Jane' == current",
    "current.matchesAny('Jane')",
    "String(current).indexOf('Jane') > -1",
    "new x_acme.Utils().can(current, 'Jane')",
  ]) {
    const masked = text.replace("Jane", P);
    for (const table of ["sys_user", "u_employee", "global", ""]) assert.equal(mask("script", text, table), masked, `${table}: ${text}`);
    assert.equal(mask("script", text, "", ANY_FIELD), masked);
    assert.equal(mask("script", text, "incident"), text);
  }
  const short = "current.getDisplayValue() == '42'";
  assert.deepEqual([mask("script", short, "sys_user"), mask("script", short, "global")], [short.replace("42", P), short]);
  for (const text of ["current.title == 'Manager' && current.active", "current.isNewRecord() && current.canWrite()", "current.getValue('title') == 'Manager'"])
    assert.equal(mask("script", text, "sys_user"), text);
});

test("names that say a person, and names that only start as a user's", () => {
  for (const name of ["username", "userid", "userId", "emailAddress", "phoneNumber", "callerName", "userEmail", "currentUser", "loginName", "user.full_name"])
    assert.equal(mask("script", `${name} == 'Jane'`), `${name} == '${P}'`, name);
  assert.equal(mask("script", "g_form.getDisplayBox('caller_id').value == 'Jane'"), `g_form.getDisplayBox('${P}').value == '${P}'`);
  for (const name of ["user_agent", "userAgent", "user_criteria", "userRole", "user_language", "userTimeZone", "lastLogin", "last_login"])
    assert.equal(mask("script", `${name} == 'x'`), `${name} == 'x'`, name);
});

test("a reference to a table whose parents are not all known counts itself; its name says nothing of other tables' fields", () => {
  const d = dictionary();
  for (const field of ["type", "stage"]) d.addField("u_left", field, "reference", "u_removed");
  d.addTable("u_left", "");
  assert.equal(query("type=Jane^stage.title=Jane^number=1", "u_left", d), `type=${P}^stage.title=${P}^number=1`);
  assert.equal(query("type=normal^stage=new^parent.type=x", "incident", d), "type=normal^stage=new^parent.type=x");
  // On a table whose own parents are not all known the field can be a parent's, also further on in a path.
  for (const table of ["u_unknown", "u_left_child"]) {
    const child = dictionary();
    child.addField("u_left", "u_owner", "reference", "u_removed");
    child.addTable("u_left_child", "u_removed_too");
    for (const path of ["u_owner", "u_owner.u_nick", "parent.u_owner", "parent.u_owner.u_nick"]) {
      assert.equal(query(`${path}=jdoe^u_rack=x`, table, child), `${path}=${P}^u_rack=x`, `${table}: ${path}`);
      assert.equal(query(`${path}=jdoe`, "incident", child), `${path}=jdoe`);
    }
  }
  assert.equal(mask("script", "type == 'normal' && current.state == 'open'", "incident", d), "type == 'normal' && current.state == 'open'");
  // The field of a view's column is on one of its tables, and the clause does not say which.
  assert.equal(mask("join", "lft_type = 'Jane' && lft_number = 'x'", "", d), `lft_type = '${P}' && lft_number = 'x'`);
  assert.equal(d.incomplete(), 1);
});

test("a join clause keeps its columns; a literal beside a person's column goes, and another form goes whole", () => {
  for (const [text, want] of Object.entries({
    "inc_caller_id = usr_sys_id && inc_active = true": "inc_caller_id = usr_sys_id && inc_active = true",
    "usr_email = 'jane@example.com' && (inc_state = 3 || inc_number = \"INC1\")": `usr_email = '${P}' && (inc_state = 3 || inc_number = "INC1")`,
    "usr_name=Jane": `usr_name=${P}`,
    // An address goes whatever column stands beside it.
    "inc_note = 'jane@example.com' && inc_active = true": `inc_note = '${P}' && inc_active = true`,
    'inc_note = "ask jane@example.com, or not" || inc_state = 3': `inc_note = "ask ${P}, or not" || inc_state = 3`,
    "inc_note = jane@example.com": P,
    [`inc_caller_id = '${ID}'`]: `inc_caller_id = '${ID}'`,
    "usr_name LIKE 'Jane'": P,
    "usr_name = 'Jane": P,
    "usr_name =": P,
  }))
    assert.equal(mask("join", text), want, text);
});

test("without a dictionary at hand, as kb shows an older build: every literal goes but the ones that can be nobody's", () => {
  assert.equal(query("priority<=2^active=true^number=INC0010001^u_x=2026-01-02", "", ANY_FIELD), `priority<=2^active=true^number=${P}^u_x=2026-01-02`);
  assert.equal(query("u_x=5550100199", "", ANY_FIELD), `u_x=${P}`);
  assert.equal(query(`priority=2^caller_id=${ID}`, "", EVERY_FIELD), `priority=${P}^caller_id=${ID}`);
  assert.equal(mask("join", "a_b = 'INC1' && a_c = 3", "", ANY_FIELD), `a_b = '${P}' && a_c = 3`);
});

test("every literal that any dictionary masks is masked by the reading for all fields, so what is held until the dictionary is complete shows no less", () => {
  const text = `caller_id.email=jane^caller_idIN${ID},June^priority=1^short_descriptionLIKEx`;
  const held = query(text, "incident", EVERY_FIELD);
  for (const literal of ["jane", "June"]) assert.ok(!held.includes(literal));
  assert.equal(query(held), held);
});

test("the e-mail addresses in a script go: literals, comments, patterns, joined literals, and anywhere when it does not parse", () => {
  const cases = {
    "gr.addQuery('email', 'jane@example.com');": "gr.addQuery('email', '<email>');",
    "// ask jane.doe+x@mail.example.com.\nvar a = `to: ${x} june@example.com`;": "// ask <email>.\nvar a = `to: ${x} <email>`;",
    "var a = \"o'brien@example.com\", b = 'mailto:jane%40example.com';": "var a = \"<email>\", b = 'mailto:<email>';",
    "var a = 'jan\\u0065@example.com';": "var a = '<email>';",
    "var a = 'jane' + '@example.com';": "var a = '<email>' + '<email>';",
    "var = jane@example.com (": "var = <email> (",
    "var a = 'žofie@příklad.example.com';": "var a = '<email>';",
  };
  for (const [text, want] of Object.entries(cases)) {
    assert.equal(maskContacts(text), want);
    assert.equal(maskContacts(want), want);
  }
  for (const text of ["x('a@b'); // pkg@1.2.3 @param {string} a.b", "var a = '@example.com';", "var a = 'x @ y.z';", "gs.info('user@');"])
    assert.equal(maskContacts(text), text);
});

test("the phone rule is off without a passing `phone` line of this masking version, and nothing but the record turns it on (B-292 AC3)", () => {
  const text = "call('+1 555 010 0199', '555-010-0199 x', '2026-01-02 03:04', '10.20.30.40', '0123456789012');";
  const line = (precision, passed = true) => ({ maskVersion: MASK_VERSION, phone: { precision, passed } });
  for (const record of [undefined, { maskVersion: MASK_VERSION }, line(0.989), line(1, false), { ...line(1), maskVersion: MASK_VERSION - 1 }]) {
    assert.equal(phoneRuleOn(MASK_VERSION, record), false, JSON.stringify(record));
    assert.equal(maskContacts(text, record), text);
  }
  assert.equal(phoneRuleOn(MASK_VERSION, line(0.99)), true);
  assert.equal(maskContacts(text, line(0.99)), "call('<phone>', '<phone> x', '2026-01-02 03:04', '10.20.30.40', '0123456789012');");
});

// --- with the masking of secrets ------------------------------------------------------------------

/** Credentials, built at run time. */
const secret = (rand, n) => `s3cr3t${n}${rand.below(1e9).toString(36)}Zq`;
const FIELDS = [
  "caller_id.email",
  "caller_id",
  "assigned_to.name",
  "u_reach",
  "u_call",
  "u_token",
  "u_api_key",
  "x.u_password",
  "priority",
  "short_description",
];
const OPERATORS = ["=", "!=", "LIKE", "STARTSWITH", "IN", "NOT IN", ">=", "ISNOTEMPTY"];

/** A random query or condition, the people and the credentials in it. */
function sample(rand) {
  const people = [];
  const secrets = [];
  const literal = (field) => {
    if (/token|key|password/.test(field)) return secrets[secrets.push(secret(rand, secrets.length)) - 1];
    const person = rand.pick([`jane${people.length}@example.com`, `Jane${people.length} Doe`, `+1 555 010 0${100 + people.length}`]);
    if (/caller|assigned|reach|call/.test(field)) return people[people.push(person) - 1];
    return rand.pick(["1", "urgent", ID, "true"]);
  };
  const count = 1 + rand.below(5);
  if (rand.below(2)) {
    const parts = Array.from({ length: count }, () => {
      const field = rand.pick(FIELDS);
      const operator = rand.pick(OPERATORS);
      const value = operator === "ISNOTEMPTY" ? "" : / ?IN$/.test(operator) ? [literal(field), literal(field)].join(",") : literal(field);
      return `${field}${operator}${value}`;
    });
    return { kind: "query", text: parts.map((part, n) => (n ? rand.pick(["^", "^OR", "^NQ"]) : "") + part).join(""), people, secrets };
  }
  const parts = Array.from({ length: count }, () => {
    const field = rand.pick(FIELDS);
    const quote = rand.pick(["'", '"']);
    return rand.pick([
      () => `current.${field} ${rand.pick(["==", "!="])} ${quote}${literal(field)}${quote}`,
      () => `gr.addQuery(${quote}${field}${quote}, ${quote}${literal(field)}${quote})`,
      () => `gr.addEncodedQuery(${quote}${field}=${literal(field)}^active=true${quote})`,
    ])();
  });
  return { kind: "script", text: parts.join(rand.pick([" && ", " || "])), people, secrets };
}

test("property: masking twice changes nothing, and neither the secrets' mask nor the persons' loses a match to the other, in either order", () => {
  const rand = random(292);
  let both = 0;
  for (let n = 0; n < 3000; n++) {
    const { kind, text, people, secrets } = sample(rand);
    const secretsOf = (value) => maskColumn(kind === "query" ? "query" : "text", value);
    const personsOf = (value) => mask(kind, value);
    const kept = personsOf(secretsOf(text));
    const reversed = secretsOf(personsOf(text));
    for (const literal of [...people, ...secrets]) {
      assert.ok(!kept.includes(literal), `${text}\n→ ${kept}`);
      assert.ok(!reversed.includes(literal), `persons first: ${text}\n→ ${reversed}`);
    }
    assert.equal(personsOf(kept), kept, text);
    assert.equal(secretsOf(kept), kept, text);
    assert.equal(personsOf(secretsOf(kept)), kept, text);
    if (people.length && secrets.length) both++;
    if (kind !== "script") continue;
    const script = maskContacts(maskScript(`if (${text}) { go(); }`).value);
    assert.equal(maskContacts(maskScript(script, true).value), script, text);
    for (const literal of [...people.filter((p) => p.includes("@")), ...secrets]) assert.ok(!script.includes(literal), script);
  }
  assert.ok(both > 500, `${both} samples hold both`);
});

test("the masks are linear in the length of a hostile text", () => {
  const shapes = {
    "at signs": (n) => "@".repeat(n),
    "local parts": (n) => "a@".repeat(n / 2),
    "domains without an end": (n) => `a@${"a.".repeat(n / 2)}`,
    apostrophes: (n) => `${"a'".repeat(n / 2)}@`,
    digits: (n) => "1 ".repeat(n / 2),
    "terms of a person": (n) => "caller_id=Jane^".repeat(n / 15).slice(0, -1),
    "an IN list": (n) => `caller_idIN${"Jane,".repeat(n / 5)}`,
    parentheses: (n) => `(${"(".repeat(n)}`,
  };
  const record = { maskVersion: MASK_VERSION, phone: { precision: 1, passed: true } };
  for (const [name, shape] of Object.entries(shapes)) {
    const time = (n) => {
      const text = shape(n);
      let best = Infinity;
      for (let i = 0; i < 3; i++) {
        const started = performance.now();
        maskContacts(`(${text}`, record);
        query(text);
        mask("join", text);
        best = Math.min(best, performance.now() - started);
      }
      return best;
    };
    const [small, large] = [time(20_000), time(160_000)];
    assert.ok(large < 50 || large < small * 24, `${name}: ${small.toFixed(1)} ms, then ${large.toFixed(1)} ms for 8 times the text`);
  }
});
