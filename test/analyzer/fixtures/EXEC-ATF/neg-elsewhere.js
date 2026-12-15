// target: es5 global
// expect-none
// start() of an object the script makes, and of a value it cannot type in a script that names no ATF API.
var clock = { start: function () { return 1; } };
clock.start();
function kgfixBegin(timer) {
  return timer.start();
}
