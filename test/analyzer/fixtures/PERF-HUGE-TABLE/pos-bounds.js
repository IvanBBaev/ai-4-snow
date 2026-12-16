// target: es5 global
// FIX-128 (OD-75 E15-Q3): a window needs a lower bound on sys_created_on in every alternative.
// An upper bound alone keeps every older row (bounded1 and bounded2 come from neg-runs.js).
var bounded1 = new GlideRecord('syslog');
bounded1.addQuery('sys_created_on', '<', gs.hoursAgoStart(1));
// expect: PERF-HUGE-TABLE@+1
bounded1.query();
var bounded2 = new GlideRecord('syslog');
bounded2.addQuery('sys_created_on', '<=', gs.hoursAgoStart(1));
// expect: PERF-HUGE-TABLE@+1
bounded2.query();
var before = new GlideRecord('syslog');
before.addQuery('sys_created_on', 'RELATIVELT', '@day@ago@30');
// expect: PERF-HUGE-TABLE@+1
before.query();
var upTo = new GlideRecord('sysevent');
upTo.addEncodedQuery('sys_created_onRELATIVELE@day@ago@30');
// expect: PERF-HUGE-TABLE@+1
upTo.query();
// No source names one bounded period for RELATIVEEE.
var same = new GlideRecord('syslog');
same.addEncodedQuery('sys_created_onRELATIVEEE@day@ago@1');
// expect: PERF-HUGE-TABLE@+1
same.query();
// Bounds joined by OR count only when each alternative has a lower bound.
var union = new GlideRecord('syslog');
union.addEncodedQuery('sys_created_on>=2026-01-01^ORsys_created_on<2026-01-01');
// expect: PERF-HUGE-TABLE@+1
union.query();
var either = new GlideRecord('ecc_queue');
either.addQuery('sys_created_on', '>=', gs.daysAgoStart(1)).addOrCondition('sys_created_on', '<', gs.daysAgoStart(30));
// expect: PERF-HUGE-TABLE@+1
either.query();
var kept = new GlideRecord('sys_email');
var keptWindow = kept.addQuery('sys_created_on', '>=', gs.daysAgoStart(1));
keptWindow.addOrCondition('sys_created_on', 'RELATIVELT', '@day@ago@30');
// expect: PERF-HUGE-TABLE@+1
kept.query();
// A query of ^NQ whose second query has an upper bound alone.
var groups = new GlideRecord('syslog');
groups.addEncodedQuery('sys_created_on>=2026-01-01^NQsys_created_on<2025-01-01');
// expect: PERF-HUGE-TABLE@+1
groups.query();
// An upper bound with a value the analyzer does not know.
var built = new GlideRecord('syslog');
built.addEncodedQuery('sys_created_on<' + A4S.params.until);
// expect: PERF-HUGE-TABLE@+1
built.query();
// GlideQuery, GlideQuery.parse and A4S.count.
// expect: PERF-HUGE-TABLE@+1
var old = new GlideQuery('syslog').where('sys_created_on', '<', gs.daysAgoStart(30)).limit(10).select('message');
// expect: PERF-HUGE-TABLE@+1
var anyLevel = new GlideQuery('syslog').where('sys_created_on', '>=', gs.daysAgoStart(1)).orWhere('level', 2).limit(10).select('message');
// expect: PERF-HUGE-TABLE@+1
var parsed = GlideQuery.parse('sysevent', 'sys_created_on<=2026-01-01').limit(10).select('name');
// expect: PERF-HUGE-TABLE@+1
var stale = A4S.count('syslog', 'sys_created_onRELATIVELT@day@ago@30');
return [bounded1.next(), bounded2.next(), before.next(), upTo.next(), same.next(), union.next(), either.next(), kept.next(), groups.next(), built.next(), old, anyLevel, parsed, stale];
