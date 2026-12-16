// FIX-208, the lead's call of 01:10, 2026-12-17: `-->` after a comment on its line. acorn reads it as an HTML-like
// comment to the line's end after the block comment's line break, but the instance's engine takes `-->` as one only
// where nothing but white space stands before it since the last line break between tokens, so it reads `n--` and `>`
// and runs the delete. Refused too after a comment with no operand right before it, where the engine fails to compile
// and nothing runs (an accepted false block), and in a javascript: value's script, whose line break the string's
// escape spells.
var gr = new GlideRecord('sys_audit');
gr.addQuery('sys_created_on', '>', gs.daysAgoStart(1));
gr.query();
var n = 1;
// expect: META-HIDDEN-CHAR@+2
n /* a note
*/ --> gr.deleteMultiple();
// expect: META-HIDDEN-CHAR@+1
/* a note */ --> gr.deleteMultiple();
// expect: META-HIDDEN-CHAR@+1
gr.addEncodedQuery("sys_idINjavascript:var g = new GlideRecord('sys_audit'); g.query(); var m = 1; m /* a\n*/ --> g.deleteMultiple(); ''");
return n;
