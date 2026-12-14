// U+034F COMBINING GRAPHEME JOINER joins nothing visible (FIX-067): inside a name, where the
// parser takes it as part of the name, a string literal and a comment.
var isAdmin = false;
// expect: META-HIDDEN-CHAR@+1
var is͏Admin = true;
// expect: META-HIDDEN-CHAR@+1
var who = 'ad͏min';
// expect: META-HIDDEN-CHAR@+1
// is͏Admin stays false
return [isAdmin, who];
