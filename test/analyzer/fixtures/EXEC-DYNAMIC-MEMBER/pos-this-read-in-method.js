// target: es5 global
// A read of this[k] can hand out any method, which may then be called plainly: no `this` is relaxed.
var Opts = Class.create();
Opts.prototype = {
  get: function (k) {
    // expect: EXEC-DYNAMIC-MEMBER@+1
    return this[k];
  },
};
