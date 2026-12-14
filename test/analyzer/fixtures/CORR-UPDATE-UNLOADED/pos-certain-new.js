// target: es5 global
// Nothing loads these records at all: update() inserts a new one, deleteRecord() has none to delete.
var gr = new GlideRecord('incident');
gr.short_description = 'Printer jam';
// expect: CORR-UPDATE-UNLOADED@+1
gr.update();
var fresh = new GlideRecord('incident');
fresh.initialize();
fresh.setValue('short_description', 'Printer jam');
// expect: CORR-UPDATE-UNLOADED@+1
fresh.update();
var queried = new GlideRecordSecure('problem');
queried.addQuery('active', true);
queried.query();
// expect: CORR-UPDATE-UNLOADED@+1
queried.deleteRecord();
var made = A4S.table('incident');
made.state = 7;
// expect: CORR-UPDATE-UNLOADED@+1
A4S.mustUpdate(made);
// expect: CORR-UPDATE-UNLOADED@+1
new GlideRecord('incident').update();
return 1;
