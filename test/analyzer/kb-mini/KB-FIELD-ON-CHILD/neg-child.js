// expect-none
// The child table itself, or a downcast with ref_.
var inc = new GlideRecord('incident');
inc.addQuery('caller_id', '681ccaf9c0a8016400b98a06818d57c7');
inc.addQuery('category', 'software');
var t = new GlideRecord('task');
t.addEncodedQuery('ref_incident.category=software');
t.addQuery('number', 'STARTSWITH', 'INC');
return [inc.getTableName(), t.getTableName()];
