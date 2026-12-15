// FIX-034: a field term of an encoded query written as a label, or with capitals, is a certain miss
// in every query position, on any record, and in every literal the query may hold.
var gr = new GlideRecord('incident');
// expect: KB-ENCODED-QUERY@+1
gr.addEncodedQuery('active=true^Assignment group=network');
// expect: KB-ENCODED-QUERY@+1
gr.addQuery('Priority<=2');
// expect: KB-ENCODED-QUERY@+1
gr.addEncodedQuery('active=true^ORDERBYDESCOpened at');
gr.setLimit(5);
gr.query();
// expect: KB-ENCODED-QUERY@+1
var open = A4S.count('incident', 'active=true^Caller.Name=Abel');
// expect: KB-ENCODED-QUERY@+1
var rows = GlideQuery.parse('incident', 'Short descriptionLIKEprinter').select('number').toArray(5);
function count(t) {
  var ga = new GlideAggregate(t);
  // expect: KB-ENCODED-QUERY@+1
  ga.addEncodedQuery('active=true^GROUPBYCategory');
  ga.addAggregate('COUNT');
  ga.query();
  return ga.next() ? ga.getAggregate('COUNT') : 0;
}
var q = 'active=true';
if (A4S.params.closed) q = 'Active=false';
var other = new GlideRecord('incident');
// expect: KB-ENCODED-QUERY@+1
other.addEncodedQuery(q);
other.setLimit(5);
other.query();
return [gr.next(), open, rows, count(A4S.params.table), other.next()];
