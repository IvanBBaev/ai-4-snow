// target: es5 global
// Values that hold themselves are searched once each, and the element in them is still found.
var gr = new GlideRecord('incident');
gr.setLimit(10);
gr.query();
var list = [];
while (gr.next()) {
  // expect: CORR-PUSH-ELEMENT@+1
  var item = { prev: item, number: gr.number };
  list.push(item);
  var a = { next: b };
  // expect: CORR-PUSH-ELEMENT@+1
  var b = { prev: a, state: gr.state };
  list.push(a);
}
return list.length;
