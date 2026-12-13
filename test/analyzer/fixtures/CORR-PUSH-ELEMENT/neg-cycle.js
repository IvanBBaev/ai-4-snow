// target: es5 global
// expect-none
// A value that holds itself (a linked list of plain values) is judged, not a stack overflow.
var gr = new GlideRecord('incident');
gr.setLimit(10);
gr.query();
var list = [];
while (gr.next()) { var item = {n: gr.getValue('number'), prev: item}; list.push(item); }
while (gr.next()) {
  var a = { next: b, n: gr.getValue('number') };
  var b = { prev: a, all: [a, b] };
  list.push(a);
}
return list.length;
