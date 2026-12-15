// FIX-095: a negated condition whose value is no sys_id, or cannot be part of one, excludes
// nothing; on a query the script writes in bulk the finding is certain, and --write refuses it
// (kb.test.js and bypass.test.js check the verdicts). NOT LIKE and DOES NOT CONTAIN, and a
// record's own sys_id (a GUID field, review round 1), are reported on such a query only.
var a = new GlideRecord('incident');
// expect: KB-REFERENCE-LITERAL@+1
a.addQuery('assigned_to', '!=', 'admin');
a.deleteMultiple();
var b = new GlideRecord('incident');
// expect: KB-REFERENCE-LITERAL@+1 KB-REFERENCE-LITERAL@+1
b.addQuery('assigned_to', 'NOT IN', ['admin', 'guest']);
b.setValue('priority', 1);
b.updateMultiple();
var c = new GlideRecord('incident');
// expect: KB-REFERENCE-LITERAL@+1
c.addQuery('assigned_to', 'NOT LIKE', 'admin');
c.deleteMultiple();
var d = new GlideRecord('incident');
// expect: KB-REFERENCE-LITERAL@+1
d.addQuery('caller_id', 'DOES NOT CONTAIN', 'kgfix_name');
d.query();
while (d.next()) d.deleteRecord();
var e = new GlideRecord('incident');
// expect: KB-REFERENCE-LITERAL@+1 KB-REFERENCE-LITERAL@+1 KB-REFERENCE-LITERAL@+1 KB-REFERENCE-LITERAL@+1
e.addEncodedQuery('active=true^assigned_to!=admin^assigned_toNOT INguest^caller_idNOT LIKEroot^caller_idNOTLIKEboss');
e.deleteMultiple();
// expect: KB-REFERENCE-LITERAL@+1
new GlideQuery('incident').where('assigned_to', '!=', 'admin').deleteMultiple();
// expect: KB-REFERENCE-LITERAL@+1
var q = new GlideQuery('incident').where('caller_id', 'NOT IN', ['admin']);
q.updateMultiple({ priority: 1 });
var f = new GlideRecord('task');
// expect: KB-REFERENCE-LITERAL@+1 KB-REFERENCE-LITERAL@+1
f.addQuery('sys_id', 'NOT IN', 'kgfix_keep_a,kgfix_keep_b');
f.deleteMultiple();
