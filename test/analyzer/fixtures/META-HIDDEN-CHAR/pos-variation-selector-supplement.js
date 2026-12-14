// Variation selectors 17 to 256 (U+E0100–U+E01EF; FIX-067): after a letter, as a run after an
// emoji, which shows as the emoji alone, and in a comment.
// expect: META-HIDDEN-CHAR@+1
var label = 'x󠄀';
// expect: META-HIDDEN-CHAR@+1
var status = `😀󠄱󠅒󠅤󠇯`;
// expect: META-HIDDEN-CHAR@+1
// 󠄀 done
return [label, status];
