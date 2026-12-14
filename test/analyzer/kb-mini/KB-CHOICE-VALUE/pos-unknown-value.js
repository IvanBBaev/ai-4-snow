// FIX-012: values that are no stored value of the choice field. A code shorter than 3 characters,
// or one only such codes are near, gets no guess at another code; a longer value keeps the stored
// value it names in other letter case, misspelt or by the words of its label (kb.test.js checks
// the suggestions).
var gr = new GlideRecord('incident');
// expect: KB-CHOICE-VALUE@+1
gr.addQuery('state', 9);
// expect: KB-CHOICE-VALUE@+1
gr.addQuery('state', 'IN', '6,10');
// expect: KB-CHOICE-VALUE@+1
gr.addEncodedQuery('active=true^state=123');
// expect: KB-CHOICE-VALUE@+1
gr.addQuery('category', 'INQUIRY');
// expect: KB-CHOICE-VALUE@+1
gr.addQuery('category', '!=', 'sofware');
// expect: KB-CHOICE-VALUE@+1
gr.addQuery('state', 'progress');
gr.setLimit(10);
gr.query();
return gr.getRowCount();
