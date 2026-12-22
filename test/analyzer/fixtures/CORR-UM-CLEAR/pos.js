// target: es5 global
// setValue(f, '') before updateMultiple() does not clear the field: 'NULL' does.
var gr = new GlideRecord('incident');
gr.addQuery('active', false);
// expect: CORR-UM-CLEAR@+1
gr.setValue('assigned_to', '');
gr.updateMultiple();

var empty = '';
var api = A4S.table('incident');
api.addQuery('priority', 5);
// expect: CORR-UM-CLEAR@+1
api.setValue(A4S.params.field, empty);
// expect: CORR-UM-CLEAR@+1
api['setValue']('assignment_group', "");
api.updateMultiple();
return 1;
