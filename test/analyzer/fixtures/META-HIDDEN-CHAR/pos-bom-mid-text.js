// U+FEFF after the start of the text, in a comment, a string literal, a template and between
// tokens, where the parser reads it as white space.
// expect: META-HIDDEN-CHAR@+1
// a byte-order mark﻿ in the middle of the text
// expect: META-HIDDEN-CHAR@+1
var name = '﻿incident';
// expect: META-HIDDEN-CHAR@+1
var table = `﻿${name}`;
// expect: META-HIDDEN-CHAR@+1
var gr = new GlideRecord(﻿table);
gr.setLimit(1);
gr.query();
return gr.next();
