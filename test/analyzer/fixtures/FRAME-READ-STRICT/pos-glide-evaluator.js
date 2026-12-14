// options: frame
// GlideEvaluator runs code from a string.
// expect: FRAME-READ-STRICT@+1
return GlideEvaluator.evaluateString('1 + 1');
