// expect: META-HIDDEN-CHAR@+0
// The analyzer gets the text after the reader removed the file's own byte-order mark: a U+FEFF
// still at the start (here the fixture's first character, in a file a second mark) is sent and
// reported at line 1, column 1.
return 1;
