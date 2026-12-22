// target: es5 global
// expect-none
// setValue() before updateMultiple(): the documented form.
var gr = new GlideRecord('incident');
gr.addQuery('active', false);
gr.setValue('state', 7);
gr.updateMultiple();
// An assignment after the write does not change what it wrote.
gr.state = 8;

// A new record in the same variable: the assignment belongs to the record before it.
var rec = new GlideRecord('problem');
rec.short_description = 'one';
rec.insert();
rec = new GlideRecord('problem');
rec.addQuery('active', false);
rec.setValue('state', 4);
rec.updateMultiple();

// Direct assignment with update() on each loaded record is no updateMultiple().
var each = new GlideRecord('incident');
each.addQuery('active', true);
each.setLimit(10);
each.query();
while (each.next()) {
  each.state = 2;
  each.update();
}

// Another record's assignment, and GlideQuery's updateMultiple(), which takes its values as an object.
var a = new GlideRecord('incident');
a.short_description = 'x';
a.insert();
var b = new GlideRecord('incident');
b.addQuery('active', false);
b.setValue('state', 7);
b.updateMultiple();
new GlideQuery('incident').where('active', false).updateMultiple({ state: 7 });

// An alias keeps the record of its time: the variable written again holds another one.
var kept = new GlideRecord('incident');
var older = kept;
kept = new GlideRecord('problem');
older.short_description = 'x';
older.insert();
kept.addQuery('active', false);
kept.setValue('state', 7);
kept.updateMultiple();

// Two functions that each make their own record in one shared variable.
var shared;
function addOne() {
  shared = new GlideRecord('incident');
  shared.short_description = 'x';
  shared.insert();
}
function closeAll() {
  shared = new GlideRecord('incident');
  shared.addQuery('active', false);
  shared.setValue('state', 7);
  shared.updateMultiple();
}
addOne();
closeAll();

// The two branches of one if: only one of them runs.
var either = new GlideRecord('incident');
if (either.get('number', A4S.params.number)) {
  either.state = 7;
  either.update();
} else {
  either.addQuery('active', false);
  either.setValue('state', 7);
  either.updateMultiple();
}

// A member named updateMultiple on a plain object.
var list = {};
list.state = 1;
list.updateMultiple = function () {};
list.updateMultiple();
return 1;
