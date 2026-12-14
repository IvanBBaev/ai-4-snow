// options: frame
// Packages reaches Java classes directly.
// expect: FRAME-READ-STRICT@+1
return Packages.java.lang.System.currentTimeMillis();
