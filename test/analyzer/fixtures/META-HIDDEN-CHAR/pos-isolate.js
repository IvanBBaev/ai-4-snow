// Bidi isolates (U+2066–U+2069) in a comment, a string literal and a template.
// expect: META-HIDDEN-CHAR@+1
// ⁦active rows⁩ ⁧only⁩
// expect: META-HIDDEN-CHAR@+1
var who = "⁨admin⁩";
// expect: META-HIDDEN-CHAR@+1
var what = `⁦${who}⁩`;
return what;
