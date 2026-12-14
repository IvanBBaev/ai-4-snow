// options: frame
// At the script's top level, arguments are those of the run's wrapper: its A4S, with the write
// helpers on an unprotected profile. An arrow function has no arguments of its own. A script reads
// only the arguments of a function it wrote.
// expect: FRAME-READ-STRICT@+1
var api = arguments[0];
// expect: FRAME-READ-STRICT@+1
var count = (() => arguments.length)();
function own() {
  return arguments.length;
}
return [api === undefined, count, own(1)];
