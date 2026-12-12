// target: es5 global
// expect-none
var rows = [];
rows.insert = function () {};
rows.insert();
var o = { update: function () {} };
o.update();
'abc'.update;
var s = 'text';
s.update();
