// target: es5 global
// expect-none
var gr = new GlideRecord('incident');
var g = gr;
if (gr.get('abc')) g.update();
var rec = new GlideRecord('incident');
var r = rec;
if (!r.get('abc')) return null;
rec.update();
A4S.mustUpdate(r);
return 1;
