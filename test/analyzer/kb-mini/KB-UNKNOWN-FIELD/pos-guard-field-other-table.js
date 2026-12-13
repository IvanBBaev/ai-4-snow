// FIX-010: isValidField() vouches for the name on its own record's table only, never on every table.
var user = new GlideRecord('sys_user');
if (!user.isValidField('actve')) return;
var gr = new GlideRecord('x_acme_wo_order');
// expect: KB-UNKNOWN-FIELD@+1
gr.addQuery('actve', false);
gr.deleteMultiple();
