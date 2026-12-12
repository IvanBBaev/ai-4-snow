// Encoded queries the platform cannot parse as meant.
var gr = new GlideRecord('incident');
// expect: KB-ENCODED-QUERY@+1
gr.addEncodedQuery('active==true');
// expect: KB-ENCODED-QUERY@+1
gr.addEncodedQuery('active=true&&priority=1');
// expect: KB-ENCODED-QUERY@+1
gr.addQuery('active=true^OR');
gr.setLimit(10);
gr.query();
// expect: KB-ENCODED-QUERY@+1
var n = A4S.count('incident', 'active==true');
return [gr.getRowCount(), n];
