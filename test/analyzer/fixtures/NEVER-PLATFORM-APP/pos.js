// target: es5 global
var scope = new GlideRecord('sys_scope');
scope.get('scope', 'x_acme_app');
scope.setValue('private', true);
// expect: NEVER-PLATFORM-APP@+1
scope.update();
var app = new GlideRecord('SYS_APP');
app.initialize();
// expect: NEVER-PLATFORM-APP@+1
app.insert();
// expect: NEVER-PLATFORM-APP@+1
new GlideQuery('sys_store_' + 'app').where('scope', 'x_acme_app').deleteMultiple();
var repo = 'sys_repo_config';
var config = new GlideRecordSecure(repo);
config.get('abc');
// expect: NEVER-PLATFORM-APP@+1
config.deleteRecord();
