// expect-none
// The escaped spelling passes: the reader sees what runs.
var rlo = "\u202E";
var zwsp = 'a' + '\u200b' + 'b';
var tag = '\uDB40\uDC41';
var isolate = /\u2066/;
var bom = String.fromCharCode(0xfeff);
return [rlo, zwsp, tag, isolate.source, bom];
