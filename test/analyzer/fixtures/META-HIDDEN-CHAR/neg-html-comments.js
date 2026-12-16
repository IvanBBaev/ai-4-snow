// expect-none
// FIX-208: the HTML-like comments both readings agree on: a decrement compared with `>`, `<!--` in code, `-->` at a
// line's start after white space only, and the markers in a string or a comment.
var n = 3;
while (n-->0) {}
var html = '<!-- a note -->';
// state: new --> done
/* <!-- a --> */
var m = n; <!-- the rest of this line is a comment for both
   --> and so is this line, after white space only
return [n, m, html];
