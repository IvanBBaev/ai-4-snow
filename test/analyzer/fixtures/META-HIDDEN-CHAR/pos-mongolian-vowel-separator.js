// U+180E MONGOLIAN VOWEL SEPARATOR, a format character with no width (FIX-067), in a comment, a
// string literal and a template.
// expect: META-HIDDEN-CHAR@+1
// limited᠎ to reads
// expect: META-HIDDEN-CHAR@+1
var table = 'incident᠎';
// expect: META-HIDDEN-CHAR@+1
var label = `${table}᠎ rows`;
return label;
