// target: es5 global
var gr = new GlideRecord('incident');
// expect: WRITE-AUTOSYSFIELDS@+1
gr.autoSysFields(false);
// expect: WRITE-AUTOSYSFIELDS@+1
gr.setForceUpdate(true);
// expect: WRITE-AUTOSYSFIELDS@+1
new GlideQuery('incident').disableAutoSysFields().where('sys_id', id).update({ state: 2 });
// expect: WRITE-AUTOSYSFIELDS@+1
new GlideQuery('incident').forceUpdate().where('sys_id', id).update({ state: 2 });
