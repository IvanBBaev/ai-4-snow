// target: es5 global
// expect-none
var gr = new GlideRecord('incident');
gr.addQuery('active', true);
gr.query();
var first = gr.next() ? gr.getValue('number') : null;
var fresh = new GlideRecord('incident');
fresh.initialize();
fresh.setValue('short_description', 'x');
var draft = fresh.getValue('short_description');
var passed = new GlideRecord('problem');
passed.addQuery('active', true);
load(passed);
var ref = gr.caller_id.getRefRecord();
return [first, draft, passed.next(), ref.getValue('name')];
