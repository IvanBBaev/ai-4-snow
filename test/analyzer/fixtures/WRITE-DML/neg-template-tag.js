// target: es2021 global
// expect-none
// Tags that write nothing: the language's own, the script's own, a read method, a plain value's method.
const html = (parts, ...values) => parts.join(values.join(','));
const rows = [];
rows.insert = html;
const gr = new GlideRecord('incident');
gr.get('abc');
return [String.raw`a\b${1}`, html`<b>${2}</b>`, rows.insert`x`, gr.getValue`number`, `update ${gr.getValue('number')}`];
