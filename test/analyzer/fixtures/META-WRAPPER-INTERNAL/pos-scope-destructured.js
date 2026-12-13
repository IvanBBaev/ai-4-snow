// target: es2021 global
// B-227: destructuring reads the member too.
// expect: META-WRAPPER-INTERNAL@+1
const { __parent__: scope } = A4S.table;
// expect: META-WRAPPER-INTERNAL@+1
function from({ caller }) {
  return caller;
}
return [scope, from(A4S.count)];
