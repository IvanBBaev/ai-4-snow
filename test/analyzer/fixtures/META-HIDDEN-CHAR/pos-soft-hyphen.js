// The soft hyphen U+00AD shows only where a line breaks at it (FIX-067): in a comment, a string
// literal, a template and a regular expression.
// expect: META-HIDDEN-CHAR@+1
// read­only
// expect: META-HIDDEN-CHAR@+1
var role = 'ad­min';
// expect: META-HIDDEN-CHAR@+1
var label = `${role}­ rows`;
// expect: META-HIDDEN-CHAR@+1
var pattern = /ad­min/;
return [role, label, pattern.test('admin')];
