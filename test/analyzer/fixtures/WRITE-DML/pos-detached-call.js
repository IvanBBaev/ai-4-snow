// target: es2021 global
// FIX-106: a write method run without its call is that write, on the line that names the method, or
// of the call when a variable holds it.
var gr = new GlideRecord('incident');
// expect: WRITE-DML@+1 EXEC-DYNAMIC-MEMBER@+1
if (gr.get('abc')) gr.update.call(gr);
// expect: WRITE-DML@+1 EXEC-DYNAMIC-MEMBER@+1
gr.insert.apply(gr, []);
// expect: WRITE-DML@+1 EXEC-DYNAMIC-MEMBER@+1
gr.insert.bind(gr)();
// expect: WRITE-DML@+1 EXEC-DYNAMIC-MEMBER@+1
gr.insert.bind(gr)`x`;
// expect: WRITE-DML@+1 EXEC-DYNAMIC-MEMBER@+1
Reflect.apply(gr.insert, gr, []);
// expect: EXEC-DYNAMIC-MEMBER@+1
var save = gr.insert;
// expect: WRITE-DML@+1 EXEC-DYNAMIC-MEMBER@+1
save.call(gr);
// expect: WRITE-DML@+1 WRITE-UPDATESET@+1 EXEC-DYNAMIC-MEMBER@+1
gr.insert.call(A4S.params.record);
// A method put where the analyzer does not follow it counts there.
// expect: WRITE-DML@+1 WRITE-UPDATESET@+1 EXEC-DYNAMIC-MEMBER@+1
var all = [gr.insert];
return all.length;
