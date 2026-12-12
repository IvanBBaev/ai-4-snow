// A misspelt table in every record constructor and in the A4S.table and A4S.count helpers.
// expect: KB-UNKNOWN-TABLE@+1
var gr = new GlideRecord('incidnt');
gr.setLimit(1);
gr.query();
// expect: KB-UNKNOWN-TABLE@+1
var ga = new GlideAggregate('u_vendors');
// expect: KB-UNKNOWN-TABLE@+1
var secure = new GlideRecordSecure('sys_usr');
// expect: KB-UNKNOWN-TABLE@+1
var names = new GlideQuery('sys_user_grup').select('name').toArray(10);
var table = 'cmdb_ci_servr';
// expect: KB-UNKNOWN-TABLE@+1
var ci = A4S.table(table);
// expect: KB-UNKNOWN-TABLE@+1
var open = A4S.count('incidnet', 'active=true');
return [names.length, open];
