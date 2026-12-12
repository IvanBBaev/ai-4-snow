// Upstream and downstream relationships of a configuration item.
var ciName = 'web-server-01';
var ci = new GlideRecord('cmdb_ci');
if (!ci.get('name', ciName)) {
  return { error: 'CI not found: ' + ciName };
}
var id = ci.getUniqueValue();
var rels = { parents: [], children: [] };
var rel = new GlideRecord('cmdb_rel_ci');
rel.addQuery('parent', id).addOrCondition('child', id);
rel.setLimit(100);
rel.query();
while (rel.next()) {
  var entry = {
    type: rel.type.getDisplayValue(),
    other: rel.getValue('parent') === id ? rel.child.getDisplayValue() : rel.parent.getDisplayValue()
  };
  if (rel.getValue('parent') === id) rels.children.push(entry);
  else rels.parents.push(entry);
}
gs.info('Found ' + (rels.parents.length + rels.children.length) + ' relationships');
return JSON.stringify(rels);
