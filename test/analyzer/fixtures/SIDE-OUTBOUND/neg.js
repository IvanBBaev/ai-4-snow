// target: es5 global
// expect-none
function RESTMessageV2() {
  return {};
}
var local = new RESTMessageV2();
var body = JSON.stringify({ a: 1 });
