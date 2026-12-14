// target: es5 global
// Text made of the record, a value left unused, and a record put in two variables at once that
// nothing loads: no code that could load the record runs before the write.
var kgfixRecord = new GlideRecord('x_kg_item');
var kgfixText = '';
kgfixText += kgfixRecord;
(kgfixRecord, 0);
// expect: CORR-UPDATE-UNLOADED@+1
kgfixRecord.update();
var kgfixOther;
var kgfixBoth = (kgfixOther = new GlideRecord('x_kg_item'));
kgfixOther.setValue('x_kg_state', 'x_kg_new');
// expect: CORR-UPDATE-UNLOADED@+1
kgfixBoth.update();
return kgfixText;
