// target: es5 global
// expect-none
// A toJSON of the script's own objects and classes, polyfills, a JSON of its own and reads of
// the built-ins are not the wrapper's print path.
function Row(n) {
  this.n = n;
}
Row.prototype.toJSON = function () { return { n: this.n }; };
var own = { toJSON: function () { return 'own'; } };
own.toJSON = function () { return 'still own'; };
var copy = {};
Object.defineProperty(copy, 'toJSON', { value: function () { return 'copy'; } });
if (!String.prototype.trim) {
  String.prototype.trim = function () { return String(this).replace(/^\s+|\s+$/g, ''); };
}
function local() {
  var JSON = { stringify: function () { return 'local'; } };
  JSON = null;
  return JSON;
}
var text = JSON.stringify([new Row(1), own, copy]);
gs.print(text);
return { text: text, local: local() };
