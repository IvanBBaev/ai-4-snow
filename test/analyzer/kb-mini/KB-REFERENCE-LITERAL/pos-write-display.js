// B-029: text that is no sys_id written into a reference, which stores a sys_id: a person's name,
// a user name, a group's name, in every write form. The verdicts are checked in kb.test.js.
var gr = new GlideRecord('incident');
if (gr.get('number', 'INC0010001')) {
  // expect: KB-REFERENCE-LITERAL@+1
  gr.setValue('assigned_to', 'Beth Anglin');
  // expect: KB-REFERENCE-LITERAL@+1
  gr.caller_id = 'abel.tuter';
  // expect: KB-REFERENCE-LITERAL@+1
  gr.assignment_group.setValue('Service Desk');
  gr.update();
}
var n = new GlideRecord('incident');
n.newRecord();
// expect: KB-REFERENCE-LITERAL@+1
n.setValue('caller_id', 'admin');
n.insert();
// expect: KB-REFERENCE-LITERAL@+1
new GlideQuery('incident').insert({ assigned_to: 'Beth Anglin' });
// expect: KB-REFERENCE-LITERAL@+1
new GlideQuery('incident').where('active', true).updateMultiple({ assignment_group: 'Network' });
