// target: es2021 global
// FIX-070: a template calls its tag, so a write method used as one is that write, on the line of the method's name.
var gr = new GlideRecord('incident');
// expect: WRITE-DML@+1 EXEC-DYNAMIC-MEMBER@+1
if (gr.get('abc')) gr.update`x`;
var alias = gr;
// expect: WRITE-DML@+1 EXEC-DYNAMIC-MEMBER@+1
alias['ins' + 'ert']``;
// expect: WRITE-DML@+1 EXEC-DYNAMIC-MEMBER@+1
(gr?.insert)`${1}`;
// The same member in an optional chain, called.
// expect: WRITE-DML@+1 EXEC-DYNAMIC-MEMBER@+1
(gr?.insert)();
// expect: WRITE-DML@+1 WRITE-UPDATESET@+1 EXEC-DYNAMIC-MEMBER@+1
((rec) => rec.insert`x`)(gr);
new GlideQuery('incident')
  .where('active', true)
  // expect: WRITE-DML@+1 EXEC-DYNAMIC-MEMBER@+1
  .insertOrUpdate`x`;
// The wrapper's helper: one finding each, as its call.
// expect: WRITE-DML@+1 WRITE-UPDATESET@+1 EXEC-DYNAMIC-MEMBER@+1
A4S.mustInsert`${gr}`;
// expect: WRITE-DML@+1 EXEC-DYNAMIC-MEMBER@+1
(A4S?.mustInsert)(gr);
return 1;
