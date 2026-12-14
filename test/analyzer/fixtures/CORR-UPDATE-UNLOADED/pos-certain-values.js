// target: es5 global
// Each variable may hold a record made in place or no record at all (an update() on null throws).
var later = new GlideRecord('incident');
later.short_description = 'x';
// expect: CORR-UPDATE-UNLOADED@+1
later.update();
later = null;
var empty = null;
empty = new GlideRecord('incident');
// expect: CORR-UPDATE-UNLOADED@+1
empty.update();
var table = 'incident';
var maybe = table ? new GlideRecord(table) : null;
// expect: CORR-UPDATE-UNLOADED@+1
maybe.update();
var rec = new GlideRecord('incident');
// expect: CORR-UPDATE-UNLOADED@+1
rec.update();
rec = rec.getUniqueValue();
var either = table ? new GlideRecord('incident') : new GlideRecord('problem');
// expect: CORR-UPDATE-UNLOADED@+1
either.updateWithReferences();
return rec;
