// The active business rules on a table, in execution order.
var table = 'incident';
var rules = [];
var br = new GlideRecord('sys_script');
br.addQuery('collection', table);
br.addActiveQuery();
br.orderBy('when');
br.orderBy('order');
br.setLimit(200);
br.query();
while (br.next()) {
  var actions = [];
  if (br.getValue('action_insert') === '1') actions.push('insert');
  if (br.getValue('action_update') === '1') actions.push('update');
  if (br.getValue('action_delete') === '1') actions.push('delete');
  if (br.getValue('action_query') === '1') actions.push('query');
  rules.push({
    name: br.getValue('name'),
    when: br.getValue('when'),
    order: parseInt(br.getValue('order'), 10),
    actions: actions.join(','),
    condition: br.getValue('condition') || ''
  });
}
return rules;
