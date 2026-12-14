// target: es5 global
var gr = new GlideRecord('incident');
var g = gr;
var h = g;
h.setValue('state', 7);
// expect: CORR-UPDATE-UNLOADED@+1
h.update();
var computed = new GlideRecord('incident');
computed.state = 2;
// expect: CORR-UPDATE-UNLOADED@+1
computed['update']();
var joined = new GlideRecord('incident');
// expect: CORR-UPDATE-UNLOADED@+1
joined['up' + 'date']();
var called = new GlideRecord('incident');
// expect: CORR-UPDATE-UNLOADED@+1
called.update.call(called);
var api = A4S;
var helped = new GlideRecord('incident');
// expect: CORR-UPDATE-UNLOADED@+1
api.mustUpdate(helped);
return 1;
