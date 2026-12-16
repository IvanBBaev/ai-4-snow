// FIX-208: in code, a character above U+FFFF whose low 16 bits are a format character or a space separator. The
// instance's engine reads it there by those bits: U+1200B, a cuneiform sign, as U+200B ZERO WIDTH SPACE, which it
// drops, and U+12000 as U+2000 EN QUAD, white space. In a name, between tokens, in a regular expression and in a
// template's substitution.
// expect: META-HIDDEN-CHAR@+1
var x = ev𒀋al('1 + 1');
// expect: META-HIDDEN-CHAR@+1
var y = 1 +𒀋2;
// expect: META-HIDDEN-CHAR@+1
var r = /inc𒀋ident/;
// expect: META-HIDDEN-CHAR@+1
var n =𒀀1;
// expect: META-HIDDEN-CHAR@+1
var t = `a${n𒀋}`;
return [x, y, r.source, n, t];
