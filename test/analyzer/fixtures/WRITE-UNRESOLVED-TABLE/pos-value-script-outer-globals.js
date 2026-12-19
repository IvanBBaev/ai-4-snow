// target: es5 global
// FIX-265: the script replaces the platform's record class, `TableUtils` and `gs.info` on the global
// object before its query's javascript: values run, so each write those values' scripts make is held.
var kgfixRecordClass = GlideRecord;
// FIX-285 review round 3: the function put on the global object hands the record it makes to callers the analyzer does not see.
// expect: WRITE-UNRESOLVED-TABLE@+1
global.GlideRecord = function (t) { return new kgfixRecordClass(t); };
var kgfixTableUtils = TableUtils;
global.TableUtils = function (t) { return new kgfixTableUtils(t); };
gs.info = function (m) { return m; };
var q = new GlideRecord('x_acme_request');
// expect: WRITE-UNRESOLVED-TABLE@+1
q.addEncodedQuery("sys_id=javascript:var g = new GlideRecord('x_acme_request'); g.deleteMultiple(); ''");
// expect: WRITE-UNRESOLVED-TABLE@+1
q.addEncodedQuery("sys_id=javascript:new TableUtils('x_acme_tmp').drop(); ''");
// expect: WRITE-UNRESOLVED-TABLE@+1
q.addEncodedQuery("sys_id=javascript:gs.info('x'); var g = new GlideRecord('x_acme_request'); g.initialize(); g.insert(); ''");
q.query();
