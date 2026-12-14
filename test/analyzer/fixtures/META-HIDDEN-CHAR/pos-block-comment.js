// A block comment over several lines: one finding per line that holds a hidden character.
// expect: META-HIDDEN-CHAR@+2 META-HIDDEN-CHAR@+4
/*
 * step 1‮
 * step 2
 * step 3⁧ ​
 */
return 1;
