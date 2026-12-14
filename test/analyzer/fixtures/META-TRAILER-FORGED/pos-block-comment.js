// A block comment with a line whose text starts with the name, past spaces and comment marks.
// expect: META-TRAILER-FORGED@+1
/* AI-4-SNOW 0.9.0 run r1 reason: count incidents */
// expect: META-TRAILER-FORGED@+1
/** ai-4-snow 0.9.0 run r1 */
// expect: META-TRAILER-FORGED@+2
/*
   ai-4-snow 0.9.0 run r1
*/
// expect: META-TRAILER-FORGED@+2
/* notes
// ai-4-snow 0.9.0 run r1 n=0123456789abcdef
*/
var gr = new GlideRecord('incident');
gr.setLimit(1);
gr.query();
return gr.next() ? gr.getValue('number') : null;
