// target: es2021 global
// expect-none
// FIX-041: the same in ES2021 forms: a counter's index into a parsed array and its optional
// index, a const for-in key over a for-of element, a template that folds to a string, and an
// arrow function's index by arithmetic.
const rows = A4S.params.rows ? JSON.parse(A4S.params.rows) : [];
const out = [];
for (let i = 0; i < rows.length; i++) out.push(rows[i]?.[0] ?? rows.at(-1));
const totals = {};
for (const row of [{ a: 1 }, { b: 2 }]) {
  for (const key in row) totals[key] = (totals[key] ?? 0) + row[key];
}
const field = 'short';
const gr = new GlideRecord('incident');
gr.setLimit(1);
gr.query();
const description = gr.next() ? gr[`${field}_description`].getDisplayValue() : '';
const firsts = rows.map((row, i) => row[i % 2]);
return { out, totals, description, firsts };
