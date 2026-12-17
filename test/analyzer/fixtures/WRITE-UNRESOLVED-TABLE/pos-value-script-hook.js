// target: es5 global
// FIX-265: a function the script hands the global object, which a query's javascript: value calls,
// rebinds a name that value's script reads before it writes.
function kgfixOther(t) { return new GlideRecord(t); }
global.kgfixHook = function () { GlideRecord = kgfixOther; };
var q = new GlideRecord('x_acme_request');
// expect: WRITE-UNRESOLVED-TABLE@+1
q.addEncodedQuery("sys_id=javascript:kgfixHook(); var g = new GlideRecord('x_acme_request'); g.get('kgfix'); g.update(); ''");
q.query();
