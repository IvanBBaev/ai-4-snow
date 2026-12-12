// Members of an assignment group, with their manager.
function membersOf(groupName) {
  var members = [];
  var m = new GlideRecord('sys_user_grmember');
  m.addQuery('group.name', groupName);
  m.setLimit(200);
  m.query();
  while (m.next()) {
    members.push({
      user: m.user.user_name.toString(),
      name: m.user.getDisplayValue(),
      manager: m.user.manager.getDisplayValue()
    });
  }
  return members;
}

var group = 'Service Desk';
return { group: group, members: membersOf(group) };
