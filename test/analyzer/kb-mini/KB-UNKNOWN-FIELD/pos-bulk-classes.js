// FIX-155: the fields a write uses in every form: the conditions of GlideMultipleUpdate and
// GlideMultipleDelete and an update's values, the query of GlideQuery.parse, the keys of the values
// GlideQuery writes, the fields applyEncodedQuery sets, and a condition of a written record that
// only the condition reader reads (an alternative, a condition added through .call).
var removed = new GlideMultipleDelete('incident');
// expect: KB-UNKNOWN-FIELD@+1
removed.addQuery('actve', false);
removed.execute();
var updated = new GlideMultipleUpdate('incident');
// expect: KB-UNKNOWN-FIELD@+1
updated.addEncodedQuery('active=false^categry=software');
// expect: KB-UNKNOWN-FIELD@+1
updated.setValue('stat', 7);
updated.execute();
// expect: KB-UNKNOWN-FIELD@+1
GlideQuery.parse('incident', 'actve=false').deleteMultiple();
// expect: KB-UNKNOWN-FIELD@+1
new GlideQuery('incident').where('active', false).updateMultiple({ stat: 7 });
var created = new GlideRecord('incident');
created.initialize();
// expect: KB-UNKNOWN-FIELD@+1
created.applyEncodedQuery('short_descriptio=x');
created.insert();
var gr = new GlideRecord('incident');
// expect: KB-UNKNOWN-FIELD@+1
gr.addQuery('active', false).addOrCondition('stat', 7);
// expect: KB-UNKNOWN-FIELD@+1
gr.addQuery.call(gr, 'priorty', 1);
gr.deleteMultiple();
