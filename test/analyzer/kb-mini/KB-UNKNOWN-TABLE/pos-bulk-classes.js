// FIX-155: the tables of GlideMultipleUpdate, GlideMultipleDelete and GlideQuery.parse are table
// uses, as a GlideRecord's are.
// expect: KB-UNKNOWN-TABLE@+1
var removed = new GlideMultipleDelete('x_acme_new');
removed.addQuery('active', false);
removed.execute();
// expect: KB-UNKNOWN-TABLE@+1
var updated = new GlideMultipleUpdate('u_vendors');
updated.addQuery('active', false);
updated.setValue('active', true);
updated.execute();
// expect: KB-UNKNOWN-TABLE@+1
GlideQuery.parse('incidnet', 'active=false').deleteMultiple();
