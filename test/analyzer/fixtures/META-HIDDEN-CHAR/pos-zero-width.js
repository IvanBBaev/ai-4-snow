// Zero-width characters and direction marks (U+200B–U+200F) in a comment, a string literal,
// a template and an identifier (U+200C and U+200D are identifier characters).
// expect: META-HIDDEN-CHAR@+1
// limit​ed to ‌read‍s
// expect: META-HIDDEN-CHAR@+1
var key = 'sys‎_id‏';
// expect: META-HIDDEN-CHAR@+1
var path = `incident​.number`;
// expect: META-HIDDEN-CHAR@+1
var isAdmin = false, is‍Admin = true;
return [key, path, isAdmin];
