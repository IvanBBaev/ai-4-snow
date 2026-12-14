// The Hangul fillers (U+3164, U+FFA0, U+115F, U+1160) are letters to the parser and blank on
// screen, so each makes a name nobody sees (FIX-067).
var params = { timeout: 30 };
// expect: META-HIDDEN-CHAR@+1
var timeout = params.timeout, ㅤ = params.ㅤ;
// expect: META-HIDDEN-CHAR@+1
var ﾠ = 1;
// expect: META-HIDDEN-CHAR@+1
var ᅟᅠ = 2;
// expect: META-HIDDEN-CHAR@+1
return [timeout, ㅤ, ﾠ, ᅟᅠ];
