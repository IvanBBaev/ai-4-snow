// expect-none
// FIX-208: an untagged template's text and a string keep a character above U+FFFF exact (U+1F680, the CJK
// U+2200B), and so do a tagged template's escapes and a javascript: value's script without one.
var done = `sent 🚀 𢀋`;
var label = String.raw`\uD83D\uDE80`;
var gr = new GlideRecord('incident');
gr.addEncodedQuery("sys_idINjavascript:gs.getUserID()");
return [done, label, gr.getEncodedQuery()];
