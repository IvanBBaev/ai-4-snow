// target: es2021 global
// FIX-041: the same in ES2021 forms: a computed key that destructures (a parameter's too), a
// template with a part the analyzer cannot read, an optional member, and a logical assignment,
// which reads the member first.
const name = ['__pro', 'to__'].join('');
// expect: META-WRAPPER-INTERNAL@+1
const { [name]: proto } = A4S.table;
// expect: META-WRAPPER-INTERNAL@+1
const scope = (() => {})[`__par${name.slice(5)}`];
// expect: META-WRAPPER-INTERNAL@+1
const optional = A4S.count?.[name];
function grab(...rest) {
  // expect: META-WRAPPER-INTERNAL@+1
  return (arguments[name] ||= rest);
}
// expect: META-WRAPPER-INTERNAL@+1
function pick({ [name]: picked }) {
  return picked;
}
return [proto, scope, optional, grab(), pick(A4S.table)];
