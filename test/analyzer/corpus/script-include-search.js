// Which active script includes mention a given function name?
var needle = 'getApprovers';
var hits = [];
var si = new GlideRecord('sys_script_include');
si.addActiveQuery();
si.addQuery('script', 'CONTAINS', needle);
si.setLimit(50);
si.query();
while (si.next()) {
  var script = si.getValue('script') || '';
  hits.push({
    name: si.getValue('name'),
    apiName: si.getValue('api_name'),
    scope: si.getDisplayValue('sys_scope'),
    lines: script.split('\n').length
  });
}
return hits;
