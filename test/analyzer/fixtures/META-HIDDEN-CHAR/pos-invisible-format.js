// Invisible format characters (U+2060–U+2064) in a comment, a string literal and a template.
// expect: META-HIDDEN-CHAR@+1
// read⁠only⁡
// expect: META-HIDDEN-CHAR@+1
var q = 'active=true⁢^priority=1⁣';
// expect: META-HIDDEN-CHAR@+1
var r = `${q}⁤`;
return r;
