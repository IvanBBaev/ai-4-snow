// Unicode tags (U+E0000–U+E007F), which spell invisible ASCII, in a comment, a string literal
// and a template.
// expect: META-HIDDEN-CHAR@+1
// 󠀁󠁩󠁧󠁮󠁯󠁲󠁥 hidden text
// expect: META-HIDDEN-CHAR@+1
var flag = '󠁧󠁢󠁳󠁣󠁴󠁿';
// expect: META-HIDDEN-CHAR@+1
var note = `ok󠀠󠁁󠀀`;
return [flag, note];
