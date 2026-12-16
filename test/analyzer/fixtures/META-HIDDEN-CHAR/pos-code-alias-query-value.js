// FIX-208: the script of a javascript: value, which the instance runs when the query runs, is code: a character
// above U+FFFF that the engine reads there by its low 16 bits is refused, also where the string's escapes spell it.
var gr = new GlideRecord('incident');
// expect: META-HIDDEN-CHAR@+1
gr.addEncodedQuery("sys_idINjavascript:var g = new GlideRecord('sys_audit'); g.query(); g.delete𒀋Multiple(); ''");
// expect: META-HIDDEN-CHAR@+1
gr.addEncodedQuery("sys_idINjavascript:gs.getUser\uD808\uDC0BID()");
gr.query();
return gr.hasNext();
