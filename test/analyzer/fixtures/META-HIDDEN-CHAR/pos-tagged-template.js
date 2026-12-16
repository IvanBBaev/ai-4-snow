// FIX-208: a tagged template's text, String.raw's included: the tag gets it from the engine as raw strings in 16-bit
// units, each character above U+FFFF cut to its low 16 bits, so U+10061 reaches String.raw as `a`. Every such
// character is refused there, an emoji too.
// expect: META-HIDDEN-CHAR@+1
var table = String.raw`sys_𐁡udit`;
// expect: META-HIDDEN-CHAR@+1
var note = String.raw`sent 🚀`;
return [table, note];
