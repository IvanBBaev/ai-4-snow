// options: frame
// gs.include loads a script include, whose code the analyzer does not see.
// expect: FRAME-READ-STRICT@+1
gs.include('x_acme_ReadHelper');
return 1;
