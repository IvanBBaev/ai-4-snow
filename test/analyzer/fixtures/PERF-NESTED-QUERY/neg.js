// target: es5 global
// expect-none
var out = [];
var groups = new GlideRecord('sys_user_group');
groups.setLimit(100);
groups.query();
while (groups.next()) {
  var ids = A4S.params.ids;
  for (var i = 0; i < ids.length; i++) out.push(ids[i] + groups.getUniqueValue());
}
return out;
