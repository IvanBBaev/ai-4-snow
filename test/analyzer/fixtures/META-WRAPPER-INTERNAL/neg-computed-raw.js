// target: es5 global
// options: raw
// expect-none
// FIX-041: without the wrapper (--raw) there is nothing of it to reach.
var name = ['__par', 'ent__'].join('');
gs.print(typeof (function () {})[name]);
