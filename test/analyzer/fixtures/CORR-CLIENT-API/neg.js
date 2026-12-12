// target: es5 global
// expect-none
var console = { log: function (m) { gs.info(m); } };
console.log('start');
var doc = new XMLDocument2();
return doc.toString();
