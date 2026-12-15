// target: es2021 global
// expect-none
// FIX-124: the same reads as pos-built-tables.js with a time window, and names with a part the script does not hold.
// Join on a literal array.
var gr1 = new GlideRecord(['sys', 'log'].join(''));
gr1.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
gr1.query();
// Join on a variable's array, its elements added one by one.
var parts = [];
parts.push('sys');
parts.push('log');
var gr2 = new GlideRecord(parts.join(''));
gr2.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
gr2.query();
// Elements stored by index.
var cells = [];
cells[0] = 'sys';
cells[1] = 'event';
var gr3 = new GlideRecord(cells.join(''));
gr3.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
gr3.query();
// A list put in order.
var letters = 'golsys'.split('').reverse();
var gr4 = new GlideRecord(letters.join(''));
gr4.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
gr4.query();
// String concat.
var prefix = 'sys';
var gr5 = new GlideRecord(prefix.concat('log'));
gr5.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
gr5.query();
// List concat.
var head = ['sys'];
var gr6 = new GlideRecord(head.concat(['log']).join(''));
gr6.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
gr6.query();
// Split.
var names = 'incident,syslog'.split(',');
var gr7 = new GlideRecord(names[1]);
gr7.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
gr7.query();
// A change of case.
var gr8 = new GlideRecord('SYSLOG'.toLowerCase());
gr8.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
gr8.query();
// A part of a text.
var gr9 = new GlideRecord('x_syslog'.slice(2));
gr9.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
gr9.query();
// Replace.
var gr10 = new GlideRecord('sys-log'.replace('-', ''));
gr10.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
gr10.query();
// Replace by a pattern.
var gr11 = new GlideRecord('sys-log'.replace(/-/g, ''));
gr11.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
gr11.query();
// Character codes.
var gr12 = new GlideRecord(String.fromCharCode(115, 121, 115, 108, 111, 103));
gr12.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
gr12.query();
// += on a variable.
var name = 'sys';
name += 'log';
var gr13 = new GlideRecord(name);
gr13.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
gr13.query();
// A text put together from what variables can hold.
var tail = A4S.params.x ? 'log' : 'event';
var gr14 = new GlideRecord('sys' + tail);
gr14.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
gr14.query();
// An object's property.
var TABLES = { log: 'syslog', work: 'incident' };
var gr15 = new GlideRecord(TABLES.log);
gr15.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
gr15.query();
// A nested property, its name computed.
var CONFIG = { tables: { log: 'syslog' } };
var gr16 = new GlideRecord(CONFIG.tables['log']);
gr16.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
gr16.query();
// A property the script sets later.
var later = {};
later.table = 'sys_email';
var gr17 = new GlideRecord(later.table);
gr17.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
gr17.query();
// A property whose name the analyzer cannot read.
var byKind = { a: 'incident', b: 'ecc_queue' };
var gr18 = new GlideRecord(byKind[A4S.params.kind]);
gr18.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
gr18.query();
// Destructuring.
var { queue } = { queue: 'ecc_queue' };
var gr19 = new GlideRecord(queue);
gr19.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
gr19.query();
// A helper's return value.
function logTable() {
  return 'syslog';
}
var gr20 = new GlideRecord(logTable());
gr20.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
gr20.query();
// A helper that builds its return value.
function full(part) {
  return 'sys' + part;
}
var gr21 = new GlideRecord(full('log'));
gr21.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
gr21.query();
// An object that cannot change.
var FIXED = Object.freeze({ log: 'syslog' });
var gr22 = new GlideRecord(FIXED.log);
gr22.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
gr22.query();
// An object made from others.
var merged = Object.assign({ log: 'incident' }, { log: 'syslog' });
var spread = { ...merged };
var gr23 = new GlideRecord(spread.log);
gr23.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
gr23.query();
// A property named by a variable.
var kind = 'log';
var gr24 = new GlideRecord(TABLES[kind]);
gr24.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
gr24.query();
// A map.
var map = new Map([['log', 'syslog']]);
var gr25 = new GlideRecord(map.get('log'));
gr25.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
gr25.query();
// New Array.
var gr26 = new GlideRecord(new Array('sys', 'log').join(''));
gr26.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
gr26.query();
// Array.from.
var gr27 = new GlideRecord(Array.from(['sys', 'log']).join(''));
gr27.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
gr27.query();
// Elements added from another list.
var more = [];
more.push(...['incident', 'syslog']);
var gr28 = new GlideRecord(more[1]);
gr28.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
gr28.query();
// Push.apply.
var lent = [];
lent.push.apply(lent, ['syslog']);
var gr29 = new GlideRecord(lent[0]);
gr29.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
gr29.query();
// A list turned round in place.
var turned = ['log', 'sys'];
turned.reverse();
var gr30 = new GlideRecord(turned.join(''));
gr30.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
gr30.query();
// Reduce without a start value.
var gr31 = new GlideRecord(['sys', 'log'].reduce(function (a, b) {
  return a + b;
}));
gr31.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
gr31.query();
// A name whose known start already says it is huge.
var gr32 = new GlideRecord('syslog000' + A4S.params.shard);
gr32.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
gr32.query();
// A method's return value, through this.
var naming = {
  table: 'syslog',
  get: function () {
    return this.table;
  },
};
var gr33 = new GlideRecord(naming.get());
gr33.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
gr33.query();
// An object's keys.
Object.keys({ syslog: 1 }).forEach(function (table) {
  var gr34 = new GlideRecord(table);
  gr34.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
  gr34.query();
});
// Names an object collects as keys.
var seen = {};
['syslog', 'incident'].forEach(function (name) {
  seen[name] = true;
});
Object.keys(seen).forEach(function (table) {
  var gr35 = new GlideRecord(table);
  gr35.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
  gr35.query();
});
// The keys of a map.
for (const [table, days] of new Map([['syslog', 1]])) {
  var gr36 = new GlideRecord(table);
  gr36.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
  gr36.query();
}
// An object's entries.
Object.entries({ syslog: 1 }).forEach(function ([table, count]) {
  var gr37 = new GlideRecord(table);
  gr37.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
  gr37.query();
});
// Spread arguments.
function bySpread(limit, table) {
  var gr38 = new GlideRecord(table);
  gr38.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
  gr38.query();
}
bySpread(...[5, 'syslog']);
// For … in.
for (var key in { sysevent: 1 }) {
  var gr39 = new GlideRecord(key);
  gr39.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
  gr39.query();
}
// A list of objects.
[{ table: 'syslog' }].forEach(function (row) {
  var gr40 = new GlideRecord(row.table);
  gr40.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
  gr40.query();
});
// .call.
function byCall(table) {
  var gr41 = new GlideRecord(table);
  gr41.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
  gr41.query();
}
byCall.call(null, 'syslog');
// .apply.
function byApply(limit, table) {
  var gr42 = new GlideRecord(table);
  gr42.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
  gr42.query();
}
byApply.apply(null, [5, 'syslog']);
// .bind.
function byBind(table) {
  var gr43 = new GlideRecord(table);
  gr43.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
  gr43.query();
}
var bound = byBind.bind(null);
bound('syslog');
// A method of an object.
var reader = {
  scan: function (table) {
    var gr44 = new GlideRecord(table);
    gr44.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
    gr44.query();
  },
};
reader.scan('syslog');
// A method that reads its object.
var own = {
  table: 'syslog',
  scan: function () {
    var gr45 = new GlideRecord(this.table);
    gr45.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
    gr45.query();
  },
};
own.scan();
// A function called where it is written.
(function (table) {
  var gr46 = new GlideRecord(table);
  gr46.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
  gr46.query();
})('syslog');
// A function under another name.
function named(table) {
  var gr47 = new GlideRecord(table);
  gr47.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
  gr47.query();
}
var other = named;
other('syslog');
// A callback of the script's own loop.
function every(list, run) {
  for (var i = 0; i < list.length; i++) run(list[i]);
}
every(['syslog'], function (table) {
  var gr48 = new GlideRecord(table);
  gr48.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
  gr48.query();
});
// A part the script does not hold: the table stays unknown.
var gr49 = new GlideRecord(['sys', A4S.params.part].join(''));
gr49.query();
// Another property than the huge table's.
var gr50 = new GlideRecord(TABLES.work);
gr50.query();
// One picked by a variable.
var work = 'work';
var gr51 = new GlideRecord(TABLES[work]);
gr51.query();
// Another element than the huge table's.
var gr52 = new GlideRecord('incident,syslog'.split(',')[0]);
gr52.query();
// One taken by a pattern.
var [firstTable] = ['incident', 'syslog'];
var gr53 = new GlideRecord(firstTable);
gr53.query();
// One of two known properties.
var which = A4S.params.x ? 'work' : 'other';
var SMALL = { work: 'incident', other: 'problem', log: 'syslog' };
var gr54 = new GlideRecord(SMALL[which]);
gr54.query();
// A known key of a map.
var gr55 = new GlideRecord(new Map([['work', 'incident'], ['log', 'syslog']]).get('work'));
gr55.query();
// A part of a list.
['incident', 'problem', 'syslog'].slice(0, 2).forEach(function (table) {
  var small = new GlideRecord(table);
  small.query();
});
// Elements put in another order.
var gr56 = new GlideRecord(['sys', 'log'].sort().join(''));
gr56.query();
// The first of each pair.
[
  ['incident', 'sys_audit'],
  ['problem', 'sys_audit'],
].forEach(function (pair) {
  var parent = new GlideRecord(pair[0]);
  parent.query();
});
// A value read from a record.
var gr57 = new GlideRecord(gr1.getValue('source'));
gr57.query();
// GlideQuery and A4S.count.
var rows = new GlideQuery(logTable()).where('sys_created_on', '>=', gs.hoursAgoStart(1)).select('message').toArray(5);
var total = A4S.count(TABLES.log, 'sys_created_on>=2026-01-01 00:00:00');
return [gr1.next(), rows, total];
