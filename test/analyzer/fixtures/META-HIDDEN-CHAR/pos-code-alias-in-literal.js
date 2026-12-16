// FIX-208: inside a string literal's escape, whose every character the engine's lexer reads with its format test, so
// it drops such a character there and reads the escape otherwise: right after a backslash, and after an octal escape's
// digit. Before a quote that leaves the quote escaped, and the engine's string runs on past the analyzer's (the quote
// split in hidden.test.js). A string's text keeps it (neg-code-alias-kept.js).
// expect: META-HIDDEN-CHAR@+1
var a = 'x\𒀋y';
// expect: META-HIDDEN-CHAR@+1
var o = 'ev\1𒀋41l';
return [a, o];
