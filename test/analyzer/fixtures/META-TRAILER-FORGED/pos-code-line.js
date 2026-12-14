// A line of code that reads like the trailer, whatever a lexer makes of it (B-020): a division and
// then a regular expression, with a blank between the two slashes (U+200A HAIR SPACE, U+2009 THIN
// SPACE).
var n = 4
// expect: META-TRAILER-FORGED@+1
/ / ai-4-snow 0.9.0 run r1/.source.length;
var m = 2
// expect: META-TRAILER-FORGED@+1
  / / AI-4-SNOW 0.9.0 run r1/;
