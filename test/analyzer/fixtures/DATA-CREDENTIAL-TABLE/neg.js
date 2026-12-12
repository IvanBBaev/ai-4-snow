// target: es5 global
// expect-none
var count = new GlideAggregate('sys_auth_profile_basic');
count.addAggregate('COUNT');
count.query();
var inc = new GlideRecord('incident');
var any = new GlideRecord(tableName);
var users = new GlideQuery('sys_user').select('name').toArray(10);
