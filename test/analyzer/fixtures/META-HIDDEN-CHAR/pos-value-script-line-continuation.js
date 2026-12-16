// FIX-208, the lead's call of 01:10, 2026-12-17: a javascript: value's script read in a script whose string literal
// holds a line continuation. The engine may keep the continuation's line break in the string's value, as older
// versions of its language did, where the analyzer drops it: the line comment then ends there, and the delete after it
// runs. Not observed on an instance, so it is refused.
var gr = new GlideRecord('incident');
// expect: META-HIDDEN-CHAR@+1
gr.addEncodedQuery("sys_idINjavascript:var g = new GlideRecord('sys_audit'); g.query(); // a note \
g.deleteMultiple(); ''");
gr.query();
return gr.hasNext();
