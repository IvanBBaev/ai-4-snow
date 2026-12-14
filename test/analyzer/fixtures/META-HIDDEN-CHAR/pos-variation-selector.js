// The variation selectors U+FE00–U+FE0F (FIX-067): after a letter, inside a name, and after a
// pictograph, where FIX-067 refuses an emoji presentation sequence too (write it as an escape);
// and the Mongolian free variation selectors (U+180B–U+180D, U+180F).
// expect: META-HIDDEN-CHAR@+1
var key = 'sys_id︀';
// expect: META-HIDDEN-CHAR@+1
var isAdmin = false, is︁Admin = true;
// expect: META-HIDDEN-CHAR@+1
var note = '⚠️ check the result';
// expect: META-HIDDEN-CHAR@+1
var text = `✔︎ done`;
// expect: META-HIDDEN-CHAR@+1
// in a comment: ᠋᠌᠍᠏
return [key, isAdmin, note, text];
