// target: es5 global
// A bulk write runs its filter's query itself (FIX-027).
var gone = new GlideRecord('sysevent');
gone.addQuery('name', 'x');
// No limit bounds a bulk write.
gone.setLimit(10);
// expect: PERF-HUGE-TABLE@+1
gone.deleteMultiple();
var queued = new GlideRecord('ecc_queue');
queued.addQuery('state', 'ready');
queued.setValue('state', 'processed');
// expect: PERF-HUGE-TABLE@+1
queued.updateMultiple();
// expect: PERF-HUGE-TABLE@+1
new GlideQuery('sysevent').where('name', 'x').deleteMultiple();
// expect: PERF-HUGE-TABLE@+1
new GlideQuery('ecc_queue').where('state', 'ready').limit(10).updateMultiple({ state: 'processed' });
// An upper bound alone keeps every older row.
var old = new GlideRecord('sysevent');
old.addQuery('sys_created_on', '<', gs.daysAgoStart(30));
// expect: PERF-HUGE-TABLE@+1
old.deleteMultiple();
// A window set after the write is none of its query.
var late = new GlideRecord('ecc_queue');
// expect: PERF-HUGE-TABLE@+1
late.deleteMultiple();
late.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
