// expect-none
// FIX-010: isValidField() on the record's own table still vouches for the name, on that record
// or another one of the table, and a dot-walked name from the table it is asked on.
var gr = new GlideRecord('x_acme_wo_order');
if (!gr.isValidField('actve')) return;
gr.addQuery('actve', false);
var probe = new GlideRecord('x_acme_wo_order');
if (probe.isValidField('u_region')) gr.addQuery('u_region', 'EMEA');
var inc = new GlideRecord('incident');
if (inc.isValidField('caller_id.u_nick')) inc.addQuery('caller_id.u_nick', 'x');
inc.setLimit(1);
inc.query();
gr.deleteMultiple();
return inc.next();
