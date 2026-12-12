// Labels or unknown values compared to choice fields.
var gr = new GlideRecord('incident');
// expect: KB-CHOICE-VALUE@+1
gr.addQuery('state', 'Closed');
// expect: KB-CHOICE-VALUE@+1
gr.addQuery('category', 'IN', 'software,hardwear');
// expect: KB-CHOICE-VALUE@+1
gr.addEncodedQuery('active=true^state!=Resolved');
gr.setLimit(10);
gr.query();
// expect: KB-CHOICE-VALUE@+1
var high = new GlideQuery('task').where('priority', 'High').count();
return high;
