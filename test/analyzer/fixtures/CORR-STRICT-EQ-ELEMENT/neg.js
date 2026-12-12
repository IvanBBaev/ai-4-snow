// target: es5 global
// expect-none
var gr = new GlideRecord('incident');
gr.get('number', 'INC0010001');
var closed = gr.getValue('state') === '7';
var same = gr.state == '7';
var empty = gr.caller_id === null;
return closed && same && empty && String(gr.active) === 'true';
