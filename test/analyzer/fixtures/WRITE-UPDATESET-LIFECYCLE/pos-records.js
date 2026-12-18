// target: es5 global
var set = new GlideRecord('sys_update_set');
set.get(setId);
set.state = 'complete';
// expect: WRITE-UPDATESET-LIFECYCLE@+1
set.update();
var fresh = new GlideRecord('sys_update_set');
fresh.initialize();
fresh.name = 'x_acme fix';
// expect: WRITE-UPDATESET-LIFECYCLE@+1
fresh.insert();
var xml = new GlideRecord('sys_update_xml');
xml.initialize();
// FIX-285 review round 3: a field set to a name the script does not declare (CORR-UNDEFINED-VAR) may put code the analyzer does not see on the record.
// expect: WRITE-UPDATESET-LIFECYCLE@+1
xml.payload = payload;
// expect: WRITE-UPDATESET-LIFECYCLE@+1
xml.insert();
// expect: WRITE-UPDATESET-LIFECYCLE@+1
new GlideQuery('sys_remote_update_set').where('sys_id', remoteId).deleteMultiple();
// expect: WRITE-UPDATESET-LIFECYCLE@+1
new GlideQuery('sys_update_set_source').where('active', true).updateMultiple({ active: false });
var problem = new GlideRecord('sys_update_preview_problem');
problem.addQuery('remote_update_set', remoteId);
// expect: WRITE-UPDATESET-LIFECYCLE@+1
problem.deleteMultiple();
