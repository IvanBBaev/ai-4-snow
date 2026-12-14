// target: es5 global
// expect-none
// Fields written and read by a computed name, a flag set only where the get() held, the
// WithReferences writes after an insert, and a record reached through (0, gr).
var gr = new GlideRecord('incident');
var field = A4S.params.field;
var before = null;
if (gr.get('abc')) {
  before = gr[field];
  gr[field] = 'x';
  gr.update();
}
var flagged = new GlideRecord('incident');
var found = false;
if (flagged.get('abc')) {
  found = true;
}
if (!found) return null;
flagged.update();
var refs = new GlideRecord('incident');
refs.initialize();
refs.insertWithReferences();
refs.updateWithReferences();
var seq = new GlideRecord('incident');
if ((0, seq).get('abc')) (0, seq).update();
var ids = ['a', 'b'];
for (var i = 0; i < ids.length; i++) {
  var each = new GlideRecord('incident');
  var loaded = each.get(ids[i]);
  if (!loaded) continue;
  each.update();
}
return before;
