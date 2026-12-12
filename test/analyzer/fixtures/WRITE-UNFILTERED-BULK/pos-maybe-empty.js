// target: es5 global
// Filters computed at run time may be empty.
function purge(query, field) {
  var a = new GlideRecord('incident');
  a.addEncodedQuery(query);
  // expect: WRITE-UNFILTERED-BULK@+1
  a.deleteMultiple();
  var b = new GlideRecord('incident');
  b.addQuery(field, 'x');
  // expect: WRITE-UNFILTERED-BULK@+1
  b.deleteMultiple();
  var c = new GlideRecord('incident');
  c.addEncodedQuery('');
  // expect: WRITE-UNFILTERED-BULK@+1
  c.updateMultiple();
  var d = new GlideRecord('incident');
  d.addEncodedQuery('ORDERBYnumber');
  // expect: WRITE-UNFILTERED-BULK@+1
  d.deleteMultiple();
}
