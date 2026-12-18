// target: es2021 global
// B-035: a method with a rule taken by destructuring from a value the analyzer types is a method
// taken without a call, for every catalogued class: a property write, a record write, a plugin's
// activation, the wrapper's write helper, and a key the analyzer cannot resolve. A pattern that
// takes no method with a rule, or a value only tested, stays a read (the lines without an
// expectation). A function the analyzer cannot type that Reflect.apply runs with a record as its receiver
// is one run on a platform object, as by call (FIX-285).
// expect: EXEC-DYNAMIC-MEMBER@+1
var { set: kgfixSet } = GlideProperties;
kgfixSet('x_acme.flag', 'x');
// expect: EXEC-DYNAMIC-MEMBER@+1
var { setProperty } = gs;
setProperty('x_acme.flag', 'x');
var gr = new GlideRecord('x_acme_task');
gr.get('kgfix');
// expect: EXEC-DYNAMIC-MEMBER@+1 EXEC-DYNAMIC-MEMBER@+2
var { deleteRecord: kgfixDelete } = gr;
Reflect.apply(kgfixDelete, gr, []);
// expect: EXEC-DYNAMIC-MEMBER@+1
var { activatePlugin: kgfixActivate } = new GlidePluginManager();
kgfixActivate('com.x_acme');
// expect: EXEC-DYNAMIC-MEMBER@+1
var { mustUpdate: kgfixSave } = A4S;
kgfixSave(gr);
function kgfixPick(k) {
  // expect: EXEC-DYNAMIC-MEMBER@+1
  var { [k]: kgfixAny } = GlideProperties;
  return kgfixAny;
}
kgfixPick('set')('x_acme.flag', 'x');
var tu = new TableUtils('incident');
var { getTables, tableExists } = tu;
var { getValue, query, next } = gr;
var { a, b } = { a: 1, b: 2 };
var { count } = A4S;
function kgfixOptions({ update = false, insert } = {}) {
  if (update) return 1;
  return insert ? 2 : 3;
}
function kgfixFlag(o) {
  var update = o.update;
  return update ? 1 : typeof update;
}
return [typeof getTables, typeof tableExists, typeof getValue, typeof query, typeof next, a + b, count('incident', 'active=true'), kgfixOptions({}), kgfixFlag({})];
