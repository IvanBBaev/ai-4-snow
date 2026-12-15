// target: es5 global
// expect: WRITE-UNRESOLVED-TABLE@+1
var md = new GlideMultipleDelete(A4S.params.t);
md.addQuery('active', false);
md.execute();
// expect: WRITE-UNRESOLVED-TABLE@+1
var mu = new GlideMultipleUpdate(['x', 'acme', 'request'].join('_'));
mu.addQuery('active', false);
mu.setValue('active', true);
mu.execute();
// expect: WRITE-UNRESOLVED-TABLE@+1
new GlideQuery(A4S.params.t).where('active', false).deleteMultiple();
// expect: WRITE-UNRESOLVED-TABLE@+1
GlideQuery.parse(A4S.params.t, 'active=false').updateMultiple({ active: true });
