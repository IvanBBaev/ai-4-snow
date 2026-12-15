// target: es2021 global
// expect-none
// FIX-126: a window keeps counting when one value it can have is not none, or is not known.
// A variable set to null and then, on some path, to a date.
var v1 = null;
if (A4S.params.a) v1 = gs.daysAgoStart(1);
var gr1_0 = new GlideRecord('syslog');
gr1_0.addQuery('sys_created_on', '>=', v1);
gr1_0.query();
var gr1_1 = new GlideRecord('syslog');
gr1_1.addQuery('sys_created_on', v1);
gr1_1.query();
var gr1_2 = new GlideRecord('syslog');
gr1_2.get('sys_created_on', v1);
new GlideQuery('syslog').where('sys_created_on', '>=', v1).select('message').toArray(10);
new GlideQuery('syslog').getBy({ sys_created_on: v1 }, ['message']);
// One that holds a date as text after an empty one.
var v2 = '';
v2 = '2026-01-01 00:00:00';
var gr2_0 = new GlideRecord('syslog');
gr2_0.addQuery('sys_created_on', '>=', v2);
gr2_0.query();
var gr2_1 = new GlideRecord('syslog');
gr2_1.addQuery('sys_created_on', v2);
gr2_1.query();
var gr2_2 = new GlideRecord('syslog');
gr2_2.get('sys_created_on', v2);
new GlideQuery('syslog').where('sys_created_on', '>=', v2).select('message').toArray(10);
new GlideQuery('syslog').getBy({ sys_created_on: v2 }, ['message']);
// A variable declared first and written in a function.
var v3;
function set3() {
  v3 = gs.daysAgoStart(1);
}
set3();
var gr3_0 = new GlideRecord('syslog');
gr3_0.addQuery('sys_created_on', '>=', v3);
gr3_0.query();
var gr3_1 = new GlideRecord('syslog');
gr3_1.addQuery('sys_created_on', v3);
gr3_1.query();
var gr3_2 = new GlideRecord('syslog');
gr3_2.get('sys_created_on', v3);
new GlideQuery('syslog').where('sys_created_on', '>=', v3).select('message').toArray(10);
new GlideQuery('syslog').getBy({ sys_created_on: v3 }, ['message']);
// A conditional expression with a date on one side.
var gr4_0 = new GlideRecord('syslog');
gr4_0.addQuery('sys_created_on', '>=', A4S.params.a ? gs.daysAgoStart(1) : null);
gr4_0.query();
var gr4_1 = new GlideRecord('syslog');
gr4_1.addQuery('sys_created_on', A4S.params.a ? gs.daysAgoStart(1) : null);
gr4_1.query();
var gr4_2 = new GlideRecord('syslog');
gr4_2.get('sys_created_on', A4S.params.a ? gs.daysAgoStart(1) : null);
new GlideQuery('syslog').where('sys_created_on', '>=', A4S.params.a ? gs.daysAgoStart(1) : null).select('message').toArray(10);
new GlideQuery('syslog').getBy({ sys_created_on: A4S.params.a ? gs.daysAgoStart(1) : null }, ['message']);
// A default that is a date.
var v5 = null;
var gr5_0 = new GlideRecord('syslog');
gr5_0.addQuery('sys_created_on', '>=', v5 || gs.daysAgoStart(1));
gr5_0.query();
var gr5_1 = new GlideRecord('syslog');
gr5_1.addQuery('sys_created_on', v5 || gs.daysAgoStart(1));
gr5_1.query();
var gr5_2 = new GlideRecord('syslog');
gr5_2.get('sys_created_on', v5 || gs.daysAgoStart(1));
new GlideQuery('syslog').where('sys_created_on', '>=', v5 || gs.daysAgoStart(1)).select('message').toArray(10);
new GlideQuery('syslog').getBy({ sys_created_on: v5 || gs.daysAgoStart(1) }, ['message']);
// A default of a variable declared without a value, whose one write is none.
var v6;
if (A4S.params.a) v6 = '';
var gr6_0 = new GlideRecord('syslog');
gr6_0.addQuery('sys_created_on', '>=', v6 ?? gs.daysAgoStart(1));
gr6_0.query();
var gr6_1 = new GlideRecord('syslog');
gr6_1.addQuery('sys_created_on', v6 ?? gs.daysAgoStart(1));
gr6_1.query();
var gr6_2 = new GlideRecord('syslog');
gr6_2.get('sys_created_on', v6 ?? gs.daysAgoStart(1));
new GlideQuery('syslog').where('sys_created_on', '>=', v6 ?? gs.daysAgoStart(1)).select('message').toArray(10);
new GlideQuery('syslog').getBy({ sys_created_on: v6 ?? gs.daysAgoStart(1) }, ['message']);
// The same with a blank string.
var v7;
if (A4S.params.a) v7 = ' ';
var gr7_0 = new GlideRecord('syslog');
gr7_0.addQuery('sys_created_on', '>=', v7 || gs.daysAgoStart(1));
gr7_0.query();
var gr7_1 = new GlideRecord('syslog');
gr7_1.addQuery('sys_created_on', v7 || gs.daysAgoStart(1));
gr7_1.query();
var gr7_2 = new GlideRecord('syslog');
gr7_2.get('sys_created_on', v7 || gs.daysAgoStart(1));
new GlideQuery('syslog').where('sys_created_on', '>=', v7 || gs.daysAgoStart(1)).select('message').toArray(10);
new GlideQuery('syslog').getBy({ sys_created_on: v7 || gs.daysAgoStart(1) }, ['message']);
// A variable also written as a member of the global object.
var v8 = null;
this.v8 = gs.daysAgoStart(1);
var gr8_0 = new GlideRecord('syslog');
gr8_0.addQuery('sys_created_on', '>=', v8);
gr8_0.query();
var gr8_1 = new GlideRecord('syslog');
gr8_1.addQuery('sys_created_on', v8);
gr8_1.query();
var gr8_2 = new GlideRecord('syslog');
gr8_2.get('sys_created_on', v8);
new GlideQuery('syslog').where('sys_created_on', '>=', v8).select('message').toArray(10);
new GlideQuery('syslog').getBy({ sys_created_on: v8 }, ['message']);
// A guard whose left side may hold a value.
var v9 = A4S.params.since;
var gr9_0 = new GlideRecord('syslog');
gr9_0.addQuery('sys_created_on', '>=', v9 && String(v9));
gr9_0.query();
var gr9_1 = new GlideRecord('syslog');
gr9_1.addQuery('sys_created_on', v9 && String(v9));
gr9_1.query();
var gr9_2 = new GlideRecord('syslog');
gr9_2.get('sys_created_on', v9 && String(v9));
new GlideQuery('syslog').where('sys_created_on', '>=', v9 && String(v9)).select('message').toArray(10);
new GlideQuery('syslog').getBy({ sys_created_on: v9 && String(v9) }, ['message']);
// A value the analyzer does not know, or null.
var v10 = A4S.params.since || null;
var gr10_0 = new GlideRecord('syslog');
gr10_0.addQuery('sys_created_on', '>=', v10);
gr10_0.query();
var gr10_1 = new GlideRecord('syslog');
gr10_1.addQuery('sys_created_on', v10);
gr10_1.query();
var gr10_2 = new GlideRecord('syslog');
gr10_2.get('sys_created_on', v10);
new GlideQuery('syslog').where('sys_created_on', '>=', v10).select('message').toArray(10);
new GlideQuery('syslog').getBy({ sys_created_on: v10 }, ['message']);
// A zero and false are values.
var v11 = 0;
var gr11_0 = new GlideRecord('syslog');
gr11_0.addQuery('sys_created_on', '>=', A4S.params.a ? v11 : false);
gr11_0.query();
var gr11_1 = new GlideRecord('syslog');
gr11_1.addQuery('sys_created_on', A4S.params.a ? v11 : false);
gr11_1.query();
var gr11_2 = new GlideRecord('syslog');
gr11_2.get('sys_created_on', A4S.params.a ? v11 : false);
new GlideQuery('syslog').where('sys_created_on', '>=', A4S.params.a ? v11 : false).select('message').toArray(10);
new GlideQuery('syslog').getBy({ sys_created_on: A4S.params.a ? v11 : false }, ['message']);
// A name nothing in the script declares.
var gr12_0 = new GlideRecord('syslog');
gr12_0.addQuery('sys_created_on', '>=', kgfixSince);
gr12_0.query();
var gr12_1 = new GlideRecord('syslog');
gr12_1.addQuery('sys_created_on', kgfixSince);
gr12_1.query();
var gr12_2 = new GlideRecord('syslog');
gr12_2.get('sys_created_on', kgfixSince);
new GlideQuery('syslog').where('sys_created_on', '>=', kgfixSince).select('message').toArray(10);
new GlideQuery('syslog').getBy({ sys_created_on: kgfixSince }, ['message']);
// A parameter.
function read13(since) {
  var gr13_0 = new GlideRecord('syslog');
  gr13_0.addQuery('sys_created_on', '>=', since);
  gr13_0.query();
  var gr13_1 = new GlideRecord('syslog');
  gr13_1.addQuery('sys_created_on', since);
  gr13_1.query();
  var gr13_2 = new GlideRecord('syslog');
  gr13_2.get('sys_created_on', since);
  new GlideQuery('syslog').where('sys_created_on', '>=', since).select('message').toArray(10);
  new GlideQuery('syslog').getBy({ sys_created_on: since }, ['message']);
}
read13(gs.daysAgoStart(1));
// The other calls that take a value.
var either = new GlideRecord('syslog');
either.addQuery('sys_created_on', '>=', gs.daysAgoStart(1)).addOrCondition('sys_created_on', v1);
either.query();
