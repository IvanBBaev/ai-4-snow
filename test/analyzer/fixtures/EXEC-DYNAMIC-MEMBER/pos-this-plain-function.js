// target: es5 global
function run(m) {
  // expect: EXEC-DYNAMIC-MEMBER@+1
  this[m]();
}
run('x');
