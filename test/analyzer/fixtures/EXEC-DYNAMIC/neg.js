// target: es5 global
// expect-none
gs.include('x_acme_helpers');
function Widget() {}
Widget.prototype.constructor = Widget;
var w = new Widget();
var same = w.constructor === Widget;
var name = w.constructor.name;
var isFn = w instanceof Function;
