// target: es5 global
// expect-none
// A record put in two variables at once and loaded through the second, a flag written once where
// the get() held, and a second name that only writes a field.
var kgfixOther;
var kgfixRecord = (kgfixOther = new GlideRecord('x_kg_item'));
if (!kgfixOther.get('x_kg_number', 'x_kg_1')) {
  return 'x_kg_not_found';
}
kgfixRecord.update();
var kgfixFlagged = new GlideRecord('x_kg_item');
var kgfixFound;
if (kgfixFlagged.get('x_kg_number', 'x_kg_2')) kgfixFound = true;
if (kgfixFound) kgfixFlagged.update();
var kgfixMain = new GlideRecord('x_kg_item');
if (kgfixMain.get('x_kg_number', 'x_kg_3')) {
  var kgfixView = kgfixMain || null;
  kgfixView.setValue('x_kg_state', 'x_kg_done');
  kgfixMain.update();
}
return kgfixRecord.getUniqueValue();
