// target: es5 global
// expect-none
var s = gs.getSession();
var v = s.getProperty('k');
var c = s.getClientData('k');
return v + c;
