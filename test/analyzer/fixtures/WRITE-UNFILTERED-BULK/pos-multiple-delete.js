// target: es5 global
var md = new GlideMultipleDelete('incident');
// expect: WRITE-UNFILTERED-BULK@+1
md.execute();
