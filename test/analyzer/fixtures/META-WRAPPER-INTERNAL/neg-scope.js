// target: es2021 global
// expect-none
// `caller` as the script's own data, a record's field or a key of an object literal, and
// `__proto__` as a string that a copy skips, reach nothing.
const gr = new GlideRecord('incident');
gr.setLimit(1);
gr.query();
const rows = [];
while (gr.next()) {
  const row = { number: gr.getValue('number') };
  row.caller = gr.caller_id.getDisplayValue();
  rows.push({ caller: row.caller, also: gr.caller_id.caller });
}
const { caller } = { caller: 'x' };
const copy = {};
for (const key in A4S.params) {
  if (key === '__proto__') continue;
  copy[key] = A4S.params[key];
}
return { rows, caller, copy };
