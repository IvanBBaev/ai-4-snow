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
return gr.getRowCount();
