// FIX-010: a later isValid() on another record of the same table changes nothing either.
var gr = new GlideRecord('x_acme_wo_order');
// expect: KB-UNKNOWN-FIELD@+1
gr.addQuery('actve', false);
gr.deleteMultiple();
var other = new GlideRecord('x_acme_wo_order');
return other.isValid();
