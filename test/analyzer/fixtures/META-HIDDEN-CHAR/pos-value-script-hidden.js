// FIX-208, the lead's calls of 23:51 and 23:58, 2026-12-16: the script of a javascript: value gets the script's own
// rules, its string's escapes decoded, so a character of the set is refused anywhere in it though the string spells
// it as an escape: an escaped U+200B that ends a block comment for the engine, which runs the delete after it, an
// escaped U+202E in a string of the value's script, and one in an allow-listed call's argument, which is no
// allow-listed call then.
var gr = new GlideRecord('incident');
// expect: META-HIDDEN-CHAR@+1
gr.addEncodedQuery("sys_idINjavascript:/* a *\u200B/ var g = new GlideRecord('sys_audit'); g.query(); g.deleteMultiple(); /* */ ''");
// expect: META-HIDDEN-CHAR@+1
gr.addEncodedQuery("sys_idINjavascript:var s = '\u202E'; s");
// expect: META-HIDDEN-CHAR@+1
gr.addEncodedQuery("sys_created_on>javascript:gs.dateGenerate('2026-01-01\u202E', '00:00:00')");
gr.query();
return gr.hasNext();
