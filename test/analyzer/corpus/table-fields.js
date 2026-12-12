// Which fields does the incident table define, and of what type?
var fields = [];
var dict = new GlideRecord('sys_dictionary');
dict.addQuery('name', 'incident');
dict.addQuery('internal_type', '!=', 'collection');
dict.orderBy('element');
dict.setLimit(500);
dict.query();
while (dict.next()) {
  fields.push({
    name: dict.getValue('element'),
    type: dict.getValue('internal_type'),
    label: dict.getValue('column_label'),
    mandatory: dict.getValue('mandatory') === '1'
  });
}
return { table: 'incident', count: fields.length, fields: fields };
