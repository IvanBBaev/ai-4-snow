// FIX-095: a negated condition whose value is a choice's label, or text a whole-number field cannot
// hold, excludes nothing compared with the stored values; on a query the script writes in bulk the
// finding is certain, and --write refuses it (kb.test.js and bypass.test.js check the verdicts). A
// value that is no stored value of the knowledge's active choices is not proven to exclude a row, so
// it is refused too (FIX-120). NOT LIKE and DOES NOT CONTAIN are reported on such a query only.
var a = new GlideRecord('incident');
// expect: KB-CHOICE-VALUE@+1
a.addQuery('state', '!=', 'Closed');
a.deleteMultiple();
var b = new GlideRecord('incident');
// expect: KB-CHOICE-VALUE@+1
b.addQuery('state', 'NOT IN', ['6', '9']);
b.setValue('priority', 1);
b.updateMultiple();
var c = new GlideRecord('incident');
// expect: KB-CHOICE-VALUE@+1
c.addQuery('category', 'DOES NOT CONTAIN', 'Database');
c.query();
while (c.next()) {
  c.setValue('priority', 1);
  A4S.mustUpdate(c);
}
var d = new GlideRecord('incident');
// expect: KB-CHOICE-VALUE@+1 KB-CHOICE-VALUE@+1
d.addEncodedQuery('active=true^state!=Resolved^categoryNOT LIKEInquiry / Help');
d.deleteMultiple();
// expect: KB-CHOICE-VALUE@+1
new GlideQuery('incident').where('state', 'NOT IN', ['Canceled']).deleteMultiple();
