// target: es5 global
// expect: WRITE-BULK@+1
var mu = new GlideMultipleUpdate('incident');
mu.addQuery('active', true);
mu.setValue('state', 2);
// expect: WRITE-BULK@+1
mu.execute();
// expect: WRITE-BULK@+1
var md = new GlideMultipleDelete('incident');
md.addQuery('active', false);
// expect: WRITE-BULK@+1
md.execute();
