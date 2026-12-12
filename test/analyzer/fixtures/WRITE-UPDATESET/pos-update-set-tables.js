// target: es5 global
var xml = new GlideRecord('sys_update_xml');
xml.addQuery('update_set', id);
// expect: WRITE-UPDATESET@+1
xml.deleteMultiple();
var set = new GlideRecord('sys_update_set');
set.get(id);
set.state = 'complete';
// expect: WRITE-UPDATESET@+1
set.update();
