// Bidi embeddings and overrides (U+202A–U+202E) in a comment, a string literal, a template and a regex.
// expect: META-HIDDEN-CHAR@+1
// note: ‪left‬ and ‫right‬ embeddings
// expect: META-HIDDEN-CHAR@+1
var label = 'admin‮txt.exe';
// expect: META-HIDDEN-CHAR@+1
var shown = `‭user‬`;
// expect: META-HIDDEN-CHAR@+1
var pattern = /a‮b/;
return [label, shown, pattern.test(label)];
