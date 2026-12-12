// target: es5 global
var out = [];
var groups = new GlideRecord('sys_user_group');
groups.setLimit(100);
groups.query();
while (groups.next()) {
  var members = new GlideRecord('sys_user_grmember');
  members.addQuery('group', groups.getUniqueValue());
  members.setLimit(100);
  // expect: PERF-GR-IN-LOOP@+1
  members.query();
  while (members.next()) {
    var roles = new GlideRecord('sys_user_has_role');
    roles.addQuery('user', members.getValue('user'));
    roles.setLimit(100);
    // expect: PERF-NESTED-QUERY@+1
    roles.query();
    out.push(roles.getRowCount());
  }
}
return out;
