// target: es5 global
// expect-none
// __a4s and __ai4snowResult in a comment, a string or as a property name are not the wrapper's.
var o = { __a4s: 1, note: '__ai4snowResult' };
return o.__a4s + A4S.count('incident', 'active=true');
