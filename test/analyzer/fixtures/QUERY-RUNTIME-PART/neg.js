// target: es5 global
// expect-none
// Conditions whose parts hold no text built at run time the analyzer cannot read (FIX-156):
// literals, numbers, an allow-listed helper's date, a record's own sys_id, a date, a list of
// literals; an ordering is no condition.
var x_kg = new GlideRecord('x_kg_table');
var x_kg_n = 5;
x_kg.addQuery('priority', '>', x_kg_n * 2);
x_kg.addQuery('sys_created_on', '>', gs.daysAgoStart(30));
var x_kg_other = new GlideRecord('x_kg_table');
x_kg_other.get('x_kg_one');
x_kg.addQuery('x_kg_ref', x_kg_other.getUniqueValue());
x_kg.addQuery('sys_updated_on', '>', new GlideDateTime());
x_kg.addQuery('x_kg_name', 'IN', ['x_kg_a', 'x_kg_b'].join(','));
x_kg.orderBy(gs.getProperty('x_kg.field'));
x_kg.query();
return x_kg.getRowCount();
