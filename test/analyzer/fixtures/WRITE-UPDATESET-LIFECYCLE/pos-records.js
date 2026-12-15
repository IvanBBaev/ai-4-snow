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
