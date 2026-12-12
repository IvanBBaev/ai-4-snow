// target: es5 global
// expect-none
var ids = [];
var gr = new GlideRecord('incident');
gr.addQuery('active', true);
gr.setLimit(100);
gr.query();
while (gr.next()) ids.push(gr.getValue('caller_id'));
var users = new GlideRecord('sys_user');
users.addQuery('sys_id', 'IN', ids.join(','));
users.query();
var names = {};
while (users.next()) names[users.getUniqueValue()] = users.getValue('name');
function lookup(id) {
  var u = new GlideRecord('sys_user');
  return u.get(id) ? u.getValue('name') : '';
}
return { names: names, first: lookup(ids[0]) };
