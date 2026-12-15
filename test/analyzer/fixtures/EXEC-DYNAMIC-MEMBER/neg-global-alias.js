// target: es5 global
// expect-none
// FIX-049: an object that is not the global object, also under a name the global object's has, and
// an alias of the global object whose members are the script's own.
var totals = {};
var sums = totals;
sums['open'] = 1;
var count = sums['open'];
var parent = { self: null };
parent.self = parent;
var same = parent['self'];
var root = this;
root.kgfixTotal = 1;
var total = root.kgfixTotal;
var g = global;
var util = new g.ArrayUtil();
g.gs.info('x');
var self = {};
function Node() {
  this.self = this;
}
var node = new Node();
self['k'] = 1;
var value = self['k'];
var Counter = Class.create();
Counter.prototype = {
  initialize: function () {
    var self = this;
    self['n'] = 0;
    self.add = function (by) {
      self['n'] += by;
    };
  },
};
// A variable that gets another value is no alias.
var either = global;
either = { name: 'x' };
var name = either['name'];
