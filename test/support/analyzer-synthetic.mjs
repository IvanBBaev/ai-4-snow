// Synthetic scripts for the analyzer's performance test (reviews/07 §9, §10.8; SAN-25).
// Deterministic: the same line count gives the same script. The blocks mix what agents
// write (queries, aggregates, loops, helper functions, object literals, string work) with
// some writes, so every rule pass has work to do. About 30 bytes per line, as in the
// 1 000-line, 30 KB budget script.

const BLOCKS = [
  (n) => [
    `// block ${n}: open records per state`,
    `var counts${n} = {};`,
    `var ga${n} = new GlideAggregate('incident');`,
    `ga${n}.addQuery('active', true);`,
    `ga${n}.addAggregate('COUNT');`,
    `ga${n}.groupBy('state');`,
    `ga${n}.query();`,
    `while (ga${n}.next()) {`,
    `  var key${n} = ga${n}.getValue('state');`,
    `  counts${n}[key${n}] = Number(ga${n}.getAggregate('COUNT'));`,
    `}`,
    `out.push(counts${n});`,
  ],
  (n) => [
    `// block ${n}: recent records with a helper`,
    `function recent${n}(table, days) {`,
    `  var rows = [];`,
    `  var gr = new GlideRecord(table);`,
    `  gr.addQuery('sys_updated_on', '>', gs.daysAgoStart(days));`,
    `  gr.orderByDesc('sys_updated_on');`,
    `  gr.setLimit(20);`,
    `  gr.query();`,
    `  while (gr.next()) {`,
    `    rows.push({`,
    `      number: gr.getValue('number'),`,
    `      state: gr.getDisplayValue('state'),`,
    `      group: gr.assignment_group.getDisplayValue()`,
    `    });`,
    `  }`,
    `  return rows;`,
    `}`,
    `out.push(recent${n}('problem', ${(n % 9) + 1}));`,
  ],
  (n) => [
    `// block ${n}: string and date work`,
    `var names${n} = ['alpha', 'beta', 'gamma', 'delta'];`,
    `var joined${n} = [];`,
    `for (var i${n} = 0; i${n} < names${n}.length; i${n}++) {`,
    `  var s${n} = names${n}[i${n}].toUpperCase();`,
    `  if (s${n}.indexOf('A') === 0) {`,
    `    joined${n}.push(s${n} + '-' + i${n});`,
    `  } else {`,
    `    joined${n}.push(s${n}.substring(0, 2));`,
    `  }`,
    `}`,
    `var when${n} = new GlideDateTime();`,
    `when${n}.addDaysUTC(-${n % 30});`,
    `out.push({ list: joined${n}.join(','), at: when${n}.getValue() });`,
  ],
  (n) => [
    `// block ${n}: fix one record`,
    `var rec${n} = new GlideRecord('incident');`,
    `if (rec${n}.get('number', 'INC${String(n).padStart(7, "0")}')) {`,
    `  rec${n}.setValue('short_description', 'Checked ' + ${n});`,
    `  rec${n}.work_notes = 'Updated by a script';`,
    `  rec${n}.update();`,
    `}`,
  ],
  (n) => [
    `// block ${n}: lookup table`,
    `var map${n} = {`,
    `  '1': 'Critical',`,
    `  '2': 'High',`,
    `  '3': 'Moderate',`,
    `  '4': 'Low'`,
    `};`,
    `var users${n} = new GlideRecord('sys_user');`,
    `users${n}.addActiveQuery();`,
    `users${n}.addQuery('department.name', 'IT');`,
    `users${n}.setLimit(5);`,
    `users${n}.query();`,
    `while (users${n}.next()) {`,
    `  out.push(users${n}.getValue('user_name') + ':' + map${n}['${(n % 4) + 1}']);`,
    `}`,
    `gs.info('block ${n} done');`,
  ],
];

/** A syntactically valid ES5 script body of exactly `lines` lines (at least 2). */
export function syntheticScript(lines) {
  const out = ["var out = [];"];
  for (let n = 0; ; n++) {
    const block = BLOCKS[n % BLOCKS.length](n);
    if (out.length + block.length > lines - 1) break;
    out.push(...block);
  }
  while (out.length < lines - 1) out.push(`// padding ${out.length}`);
  out.push("return out.length;");
  return out.join("\n");
}
