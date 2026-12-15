// target: es5 global
// FIX-126: a window whose value can only be none bounds nothing, on every call that takes one.
// A variable that holds null.
var v1 = null;
var gr1_0 = new GlideRecord('syslog');
gr1_0.addQuery('sys_created_on', '>=', v1);
// expect: PERF-HUGE-TABLE@+1
gr1_0.query();
var gr1_1 = new GlideRecord('syslog');
gr1_1.addQuery('sys_created_on', v1);
// expect: PERF-HUGE-TABLE@+1
gr1_1.query();
var gr1_2 = new GlideRecord('syslog');
// expect: PERF-HUGE-TABLE@+1
gr1_2.get('sys_created_on', v1);
// expect: PERF-HUGE-TABLE@+1
new GlideQuery('syslog').where('sys_created_on', '>=', v1).select('message').toArray(10);
// expect: PERF-HUGE-TABLE@+1
new GlideQuery('syslog').getBy({ sys_created_on: v1 }, ['message']);
// One that holds undefined, or is never written.
var v2 = undefined;
var w2;
var gr2_0 = new GlideRecord('syslog');
gr2_0.addQuery('sys_created_on', '>=', A4S.params.a ? v2 : w2);
// expect: PERF-HUGE-TABLE@+1
gr2_0.query();
var gr2_1 = new GlideRecord('syslog');
gr2_1.addQuery('sys_created_on', A4S.params.a ? v2 : w2);
// expect: PERF-HUGE-TABLE@+1
gr2_1.query();
var gr2_2 = new GlideRecord('syslog');
// expect: PERF-HUGE-TABLE@+1
gr2_2.get('sys_created_on', A4S.params.a ? v2 : w2);
// expect: PERF-HUGE-TABLE@+1
new GlideQuery('syslog').where('sys_created_on', '>=', A4S.params.a ? v2 : w2).select('message').toArray(10);
// expect: PERF-HUGE-TABLE@+1
new GlideQuery('syslog').getBy({ sys_created_on: A4S.params.a ? v2 : w2 }, ['message']);
// One that holds void 0.
var v3 = void 0;
var gr3_0 = new GlideRecord('syslog');
gr3_0.addQuery('sys_created_on', '>=', v3);
// expect: PERF-HUGE-TABLE@+1
gr3_0.query();
var gr3_1 = new GlideRecord('syslog');
gr3_1.addQuery('sys_created_on', v3);
// expect: PERF-HUGE-TABLE@+1
gr3_1.query();
var gr3_2 = new GlideRecord('syslog');
// expect: PERF-HUGE-TABLE@+1
gr3_2.get('sys_created_on', v3);
// expect: PERF-HUGE-TABLE@+1
new GlideQuery('syslog').where('sys_created_on', '>=', v3).select('message').toArray(10);
// expect: PERF-HUGE-TABLE@+1
new GlideQuery('syslog').getBy({ sys_created_on: v3 }, ['message']);
// One that holds an empty string, and one a blank string.
var v4 = '';
var w4 = '  ';
var gr4_0 = new GlideRecord('syslog');
gr4_0.addQuery('sys_created_on', '>=', A4S.params.a ? v4 : w4);
// expect: PERF-HUGE-TABLE@+1
gr4_0.query();
var gr4_1 = new GlideRecord('syslog');
gr4_1.addQuery('sys_created_on', A4S.params.a ? v4 : w4);
// expect: PERF-HUGE-TABLE@+1
gr4_1.query();
var gr4_2 = new GlideRecord('syslog');
// expect: PERF-HUGE-TABLE@+1
gr4_2.get('sys_created_on', A4S.params.a ? v4 : w4);
// expect: PERF-HUGE-TABLE@+1
new GlideQuery('syslog').where('sys_created_on', '>=', A4S.params.a ? v4 : w4).select('message').toArray(10);
// expect: PERF-HUGE-TABLE@+1
new GlideQuery('syslog').getBy({ sys_created_on: A4S.params.a ? v4 : w4 }, ['message']);
// A blank string.
var gr5_0 = new GlideRecord('syslog');
gr5_0.addQuery('sys_created_on', '>=', ' ');
// expect: PERF-HUGE-TABLE@+1
gr5_0.query();
var gr5_1 = new GlideRecord('syslog');
gr5_1.addQuery('sys_created_on', ' ');
// expect: PERF-HUGE-TABLE@+1
gr5_1.query();
var gr5_2 = new GlideRecord('syslog');
// expect: PERF-HUGE-TABLE@+1
gr5_2.get('sys_created_on', ' ');
// expect: PERF-HUGE-TABLE@+1
new GlideQuery('syslog').where('sys_created_on', '>=', ' ').select('message').toArray(10);
// expect: PERF-HUGE-TABLE@+1
new GlideQuery('syslog').getBy({ sys_created_on: ' ' }, ['message']);
// Through three variables.
var u6 = null;
var v6 = u6;
var w6 = v6;
var gr6_0 = new GlideRecord('syslog');
gr6_0.addQuery('sys_created_on', '>=', w6);
// expect: PERF-HUGE-TABLE@+1
gr6_0.query();
var gr6_1 = new GlideRecord('syslog');
gr6_1.addQuery('sys_created_on', w6);
// expect: PERF-HUGE-TABLE@+1
gr6_1.query();
var gr6_2 = new GlideRecord('syslog');
// expect: PERF-HUGE-TABLE@+1
gr6_2.get('sys_created_on', w6);
// expect: PERF-HUGE-TABLE@+1
new GlideQuery('syslog').where('sys_created_on', '>=', w6).select('message').toArray(10);
// expect: PERF-HUGE-TABLE@+1
new GlideQuery('syslog').getBy({ sys_created_on: w6 }, ['message']);
// Written twice, with none each time.
var v7 = null;
if (A4S.params.a) v7 = '';
var gr7_0 = new GlideRecord('syslog');
gr7_0.addQuery('sys_created_on', '>=', v7);
// expect: PERF-HUGE-TABLE@+1
gr7_0.query();
var gr7_1 = new GlideRecord('syslog');
gr7_1.addQuery('sys_created_on', v7);
// expect: PERF-HUGE-TABLE@+1
gr7_1.query();
var gr7_2 = new GlideRecord('syslog');
// expect: PERF-HUGE-TABLE@+1
gr7_2.get('sys_created_on', v7);
// expect: PERF-HUGE-TABLE@+1
new GlideQuery('syslog').where('sys_created_on', '>=', v7).select('message').toArray(10);
// expect: PERF-HUGE-TABLE@+1
new GlideQuery('syslog').getBy({ sys_created_on: v7 }, ['message']);
// A conditional expression with no value on either side.
var gr8_0 = new GlideRecord('syslog');
gr8_0.addQuery('sys_created_on', '>=', A4S.params.a ? null : '');
// expect: PERF-HUGE-TABLE@+1
gr8_0.query();
var gr8_1 = new GlideRecord('syslog');
gr8_1.addQuery('sys_created_on', A4S.params.a ? null : '');
// expect: PERF-HUGE-TABLE@+1
gr8_1.query();
var gr8_2 = new GlideRecord('syslog');
// expect: PERF-HUGE-TABLE@+1
gr8_2.get('sys_created_on', A4S.params.a ? null : '');
// expect: PERF-HUGE-TABLE@+1
new GlideQuery('syslog').where('sys_created_on', '>=', A4S.params.a ? null : '').select('message').toArray(10);
// expect: PERF-HUGE-TABLE@+1
new GlideQuery('syslog').getBy({ sys_created_on: A4S.params.a ? null : '' }, ['message']);
// One kept in a variable.
var v9 = A4S.params.a ? null : undefined;
var gr9_0 = new GlideRecord('syslog');
gr9_0.addQuery('sys_created_on', '>=', v9);
// expect: PERF-HUGE-TABLE@+1
gr9_0.query();
var gr9_1 = new GlideRecord('syslog');
gr9_1.addQuery('sys_created_on', v9);
// expect: PERF-HUGE-TABLE@+1
gr9_1.query();
var gr9_2 = new GlideRecord('syslog');
// expect: PERF-HUGE-TABLE@+1
gr9_2.get('sys_created_on', v9);
// expect: PERF-HUGE-TABLE@+1
new GlideQuery('syslog').where('sys_created_on', '>=', v9).select('message').toArray(10);
// expect: PERF-HUGE-TABLE@+1
new GlideQuery('syslog').getBy({ sys_created_on: v9 }, ['message']);
// A guard that can only stop at the variable.
var v10 = null;
var gr10_0 = new GlideRecord('syslog');
gr10_0.addQuery('sys_created_on', '>=', v10 && v10.getValue());
// expect: PERF-HUGE-TABLE@+1
gr10_0.query();
var gr10_1 = new GlideRecord('syslog');
gr10_1.addQuery('sys_created_on', v10 && v10.getValue());
// expect: PERF-HUGE-TABLE@+1
gr10_1.query();
var gr10_2 = new GlideRecord('syslog');
// expect: PERF-HUGE-TABLE@+1
gr10_2.get('sys_created_on', v10 && v10.getValue());
// expect: PERF-HUGE-TABLE@+1
new GlideQuery('syslog').where('sys_created_on', '>=', v10 && v10.getValue()).select('message').toArray(10);
// expect: PERF-HUGE-TABLE@+1
new GlideQuery('syslog').getBy({ sys_created_on: v10 && v10.getValue() }, ['message']);
// A default that is none as well.
var v11 = null;
var gr11_0 = new GlideRecord('syslog');
gr11_0.addQuery('sys_created_on', '>=', v11 || '');
// expect: PERF-HUGE-TABLE@+1
gr11_0.query();
var gr11_1 = new GlideRecord('syslog');
gr11_1.addQuery('sys_created_on', v11 || '');
// expect: PERF-HUGE-TABLE@+1
gr11_1.query();
var gr11_2 = new GlideRecord('syslog');
// expect: PERF-HUGE-TABLE@+1
gr11_2.get('sys_created_on', v11 || '');
// expect: PERF-HUGE-TABLE@+1
new GlideQuery('syslog').where('sys_created_on', '>=', v11 || '').select('message').toArray(10);
// expect: PERF-HUGE-TABLE@+1
new GlideQuery('syslog').getBy({ sys_created_on: v11 || '' }, ['message']);
// Variables written with each other.
var v12 = null;
var w12 = v12;
if (A4S.params.a) v12 = w12 || null;
var gr12_0 = new GlideRecord('syslog');
gr12_0.addQuery('sys_created_on', '>=', v12);
// expect: PERF-HUGE-TABLE@+1
gr12_0.query();
var gr12_1 = new GlideRecord('syslog');
gr12_1.addQuery('sys_created_on', v12);
// expect: PERF-HUGE-TABLE@+1
gr12_1.query();
var gr12_2 = new GlideRecord('syslog');
// expect: PERF-HUGE-TABLE@+1
gr12_2.get('sys_created_on', v12);
// expect: PERF-HUGE-TABLE@+1
new GlideQuery('syslog').where('sys_created_on', '>=', v12).select('message').toArray(10);
// expect: PERF-HUGE-TABLE@+1
new GlideQuery('syslog').getBy({ sys_created_on: v12 }, ['message']);
// Joined from empty parts.
var v13 = '';
var gr13_0 = new GlideRecord('syslog');
gr13_0.addQuery('sys_created_on', '>=', v13 + '');
// expect: PERF-HUGE-TABLE@+1
gr13_0.query();
var gr13_1 = new GlideRecord('syslog');
gr13_1.addQuery('sys_created_on', v13 + '');
// expect: PERF-HUGE-TABLE@+1
gr13_1.query();
var gr13_2 = new GlideRecord('syslog');
// expect: PERF-HUGE-TABLE@+1
gr13_2.get('sys_created_on', v13 + '');
// expect: PERF-HUGE-TABLE@+1
new GlideQuery('syslog').where('sys_created_on', '>=', v13 + '').select('message').toArray(10);
// expect: PERF-HUGE-TABLE@+1
new GlideQuery('syslog').getBy({ sys_created_on: v13 + '' }, ['message']);
// A property of the same name that a constructor sets.
var v14 = '';
function Scan14() {
  this.v14 = A4S.params.a;
}
new Scan14();
var gr14_0 = new GlideRecord('syslog');
gr14_0.addQuery('sys_created_on', '>=', v14);
// expect: PERF-HUGE-TABLE@+1
gr14_0.query();
var gr14_1 = new GlideRecord('syslog');
gr14_1.addQuery('sys_created_on', v14);
// expect: PERF-HUGE-TABLE@+1
gr14_1.query();
var gr14_2 = new GlideRecord('syslog');
// expect: PERF-HUGE-TABLE@+1
gr14_2.get('sys_created_on', v14);
// expect: PERF-HUGE-TABLE@+1
new GlideQuery('syslog').where('sys_created_on', '>=', v14).select('message').toArray(10);
// expect: PERF-HUGE-TABLE@+1
new GlideQuery('syslog').getBy({ sys_created_on: v14 }, ['message']);
// One that is none as well.
var v15 = null;
function Scan15() {
  this.v15 = null;
}
new Scan15();
var gr15_0 = new GlideRecord('syslog');
gr15_0.addQuery('sys_created_on', '>=', v15);
// expect: PERF-HUGE-TABLE@+1
gr15_0.query();
var gr15_1 = new GlideRecord('syslog');
gr15_1.addQuery('sys_created_on', v15);
// expect: PERF-HUGE-TABLE@+1
gr15_1.query();
var gr15_2 = new GlideRecord('syslog');
// expect: PERF-HUGE-TABLE@+1
gr15_2.get('sys_created_on', v15);
// expect: PERF-HUGE-TABLE@+1
new GlideQuery('syslog').where('sys_created_on', '>=', v15).select('message').toArray(10);
// expect: PERF-HUGE-TABLE@+1
new GlideQuery('syslog').getBy({ sys_created_on: v15 }, ['message']);
// An assignment.
var v16;
var gr16_0 = new GlideRecord('syslog');
gr16_0.addQuery('sys_created_on', '>=', (v16 = null));
// expect: PERF-HUGE-TABLE@+1
gr16_0.query();
var gr16_1 = new GlideRecord('syslog');
gr16_1.addQuery('sys_created_on', (v16 = null));
// expect: PERF-HUGE-TABLE@+1
gr16_1.query();
var gr16_2 = new GlideRecord('syslog');
// expect: PERF-HUGE-TABLE@+1
gr16_2.get('sys_created_on', (v16 = null));
// expect: PERF-HUGE-TABLE@+1
new GlideQuery('syslog').where('sys_created_on', '>=', (v16 = null)).select('message').toArray(10);
// expect: PERF-HUGE-TABLE@+1
new GlideQuery('syslog').getBy({ sys_created_on: (v16 = null) }, ['message']);
// A local variable beside a property of the same name.
function local() {
  var since = null;
  this.since = gs.daysAgoStart(1);
  var inner = new GlideRecord('syslog');
  inner.addQuery('sys_created_on', '>=', since);
  // expect: PERF-HUGE-TABLE@+1
  inner.query();
}
local();
// The other calls that take a value.
var either = new GlideRecord('syslog');
either.addQuery('sys_created_on', '>=', gs.daysAgoStart(1)).addOrCondition('sys_created_on', v1);
// expect: PERF-HUGE-TABLE@+1
either.query();
var encoded = new GlideRecord('syslog');
encoded.addEncodedQuery('sys_created_on>= ');
// expect: PERF-HUGE-TABLE@+1
encoded.query();
var blank = ' ';
var joined = new GlideRecord('syslog');
joined.addEncodedQuery('sys_created_on>=' + blank);
// expect: PERF-HUGE-TABLE@+1
joined.query();
