// target: es5 global
// A write method taken as a value runs on any record.
var gr = new GlideRecord('x_acme_request');
// expect: WRITE-UNRESOLVED-TABLE@+1
var remove = gr.deleteRecord;
remove.call(A4S.params.record);
// expect: WRITE-UNRESOLVED-TABLE@+1
gr.update.call(A4S.params.record);
var other = new GlideRecord(A4S.params.t);
// expect: WRITE-UNRESOLVED-TABLE@+1
other[A4S.params.method]();
