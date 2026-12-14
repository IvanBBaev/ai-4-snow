// target: es5 global
// expect-none
var Opts = Class.create();
Opts.prototype = {
  initialize: function (o) {
    for (var k in o) this[k] = o[k];
  },
  get: function (k) {
    return this['total'] + k;
  },
};
function Plain(v) {
  this['v'] = v;
}
var p = new Plain(1);
var cb = function (o) {
  [1].forEach(function (x) {
    o.n = x;
  });
};
