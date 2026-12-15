// target: es5 global
// FIX-048: a sys_properties row the script does not name may be the reserved property's.
var byId = new GlideRecord('sys_properties');
if (byId.get(A4S.params.id)) {
  byId.value = 'x';
  // expect: WRITE-POLICY-PROPERTY@+1 WRITE-PROPERTY@+1 WRITE-SECURITY-TABLE@+1
  byId.update();
}
var byLike = new GlideRecord('sys_properties');
byLike.addEncodedQuery('nameLIKEx_acme');
byLike.query();
while (byLike.next()) {
  byLike.value = 'x';
  // expect: WRITE-POLICY-PROPERTY@+1 WRITE-PROPERTY@+1 WRITE-SECURITY-TABLE@+1
  byLike.update();
}
