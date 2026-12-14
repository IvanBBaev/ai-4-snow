// U+061C ARABIC LETTER MARK, a bidi mark like U+200F (FIX-067), in a comment, a string literal, a
// template and a regular expression.
// expect: META-HIDDEN-CHAR@+1
// the group name؜, in Arabic
// expect: META-HIDDEN-CHAR@+1
var label = 'admin؜txt.exe';
// expect: META-HIDDEN-CHAR@+1
var shown = `؜${label}`;
// expect: META-HIDDEN-CHAR@+1
var pattern = /a؜b/;
return [label, shown, pattern.test(label)];
