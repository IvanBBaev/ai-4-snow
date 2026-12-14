// Read through a helper class built the way script includes are: Class.create, this[k] in a
// method and a constructor, and global.X references.
var Counter = Class.create();
Counter.prototype = {
  initialize: function (opts) {
    for (var k in opts) this[k] = opts[k];
    this.total = 0;
  },
  add: function (n) {
    this['total'] += n;
    return this;
  },
  type: 'Counter',
};
var Box = function (v) {
  this['value'] = v;
};
var Handler = Object.extendsObject(global.AbstractAjaxProcessor, {
  run: function () {
    return 1;
  },
});
var list = new global.ArrayUtil();
var gr = new GlideRecord('incident');
gr.addQuery('active', true);
gr.setLimit(5);
gr.query();
var n = 0;
while (gr.next()) {
  n++;
}
var empty = global.JSUtil.nil('');
var bare = Object.create(null);
var box = new Box(n);
var counter = new Counter({ start: 1 });
return { n: counter.add(n).total, empty: empty, boxed: box.value };
