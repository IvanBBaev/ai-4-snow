// target: es5 global
new GlideQuery('incident')
  .where('sys_id', id)
  // expect: WRITE-DML@+1
  .update({ state: 2 });
var q = new GlideQuery('incident');
// expect: WRITE-DML@+1
q.insertOrUpdate({ sys_id: id, state: 2 });
// expect: WRITE-DML@+1
new GlideQuery('incident').insert({ short_description: 'x' });
