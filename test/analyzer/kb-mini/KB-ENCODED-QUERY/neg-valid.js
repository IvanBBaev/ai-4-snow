// expect-none
// Well-formed encoded queries, script values and queries built at run time.
var gr = new GlideRecord('incident');
gr.addEncodedQuery('active=true^priority<=2^ORpriority=3^NQstate=7');
gr.addEncodedQuery('opened_at>=javascript:gs.daysAgoStart(7)^ORDERBYnumber');
gr.addEncodedQuery(A4S.params.query);
gr.addEncodedQuery('123TEXTQUERY321=printer');
gr.setLimit(10);
gr.query();
return gr.getRowCount();
