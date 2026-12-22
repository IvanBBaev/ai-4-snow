// B-029: a choice label written as the stored value, in every write form: setValue, an
// assignment, the element's setValue, a new record's fields, a GlideMultipleUpdate's value and the
// objects GlideQuery writes; and a value that is neither a value nor a label (a warning). The
// verdicts (a block in write mode on current knowledge) are checked in kb.test.js.
var gr = new GlideRecord('incident');
if (gr.get('number', 'INC0010001')) {
  // expect: KB-CHOICE-VALUE@+1
  gr.setValue('state', 'Closed');
  // expect: KB-CHOICE-VALUE@+1
  gr.category = 'Software';
  // expect: KB-CHOICE-VALUE@+1
  gr.priority.setValue('1 - Critical');
  // expect: KB-CHOICE-VALUE@+1
  gr['state'] = 'Resolved';
  gr.update();
}
var label = 'In Progress';
var n = new GlideRecord('incident');
n.initialize();
// expect: KB-CHOICE-VALUE@+1
n.state = label;
// expect: KB-CHOICE-VALUE@+1
n.category = 'Hard' + 'ware';
n.insert();
var m = new GlideMultipleUpdate('incident');
m.addQuery('active', true);
// expect: KB-CHOICE-VALUE@+1
m.setValue('state', 'On Hold');
m.execute();
// expect: KB-CHOICE-VALUE@+1
new GlideQuery('incident').insert({ state: 'New', short_description: 'Closed' });
// expect: KB-CHOICE-VALUE@+1
new GlideQuery('incident').where('active', true).updateMultiple({ 'state': 'Canceled' });
// expect: KB-CHOICE-VALUE@+1
new GlideQuery('incident').where('sys_id', '0a52d3dcd7011200f2d224837e6103f2').update({ category: 'banana' });
