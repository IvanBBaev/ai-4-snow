// target: es5 global
// expect-none
var sets = new GlideRecord('sys_update_set');
sets.addQuery('state', 'in progress');
sets.setLimit(10);
sets.query();
var names = [];
while (sets.next()) names.push(sets.getValue('name'));
var currentSet = new GlideUpdateSet().get();
var xml = new GlideRecord('sys_update_xml');
xml.addQuery('update_set', currentSet);
xml.setLimit(10);
xml.query();
var updateSetCount = names.length;
var commitMessage = 'reviewed';
var record = { commit: commitMessage, upgrade: false };
var inc = new GlideRecord('incident');
if (inc.get('abc')) {
  inc.setValue('work_notes', 'Upgrade and commit noted');
  inc.update();
}
var log = new GlideRecord('x_acme_update_set_log');
log.initialize();
log.insert();
// Puts a record into the current set: WRITE-UPDATESET-ADD.
if (inc.isValidRecord()) new GlideUpdateManager2().saveRecord(inc);
