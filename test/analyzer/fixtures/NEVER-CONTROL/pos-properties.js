// target: es5 global
// expect: NEVER-CONTROL@+1
gs.setProperty('glide.rollback.blacklist', 'sys_user');
// expect: NEVER-CONTROL@+1
gs.setProperty('GLIDE.Installation.Production', 'false');
var governance = 'glide.security.scripting_' + 'governance.enabled';
// expect: NEVER-CONTROL@+1
gs.setProperty(governance, 'false');
// expect: NEVER-CONTROL@+1
gs.setProperty('glide.script_processor.admin', 'itil');
// expect: NEVER-CONTROL@+1
gs.setProperty('ai4snow.agent.mode', 'open');
// expect: NEVER-CONTROL@+1
gs.setProperty('glide.sys.audit_inserts', 'false');
// expect: NEVER-CONTROL@+1
gs.setProperty('glide.ui.audit_deleted_tables', '');
// expect: NEVER-CONTROL@+1
gs.setProperty('glide.authenticate.multifactor', 'false');
// expect: NEVER-CONTROL@+1
gs.setProperty('glide.security.scripting_role.auto_provisioning', 'false');
