// target: es2021 global
// expect-none
// A tested load whose method is read in parentheses, with an optional chain too, guards the write
// after it as the plain call does: a call, a tag, an early return and a loop (FIX-109).
var kgfixRecord = new GlideRecord('x_kg_item');
if ((kgfixRecord?.get)('x_kg_number', 'x_kg_1')) kgfixRecord.update();
var kgfixPlain = new GlideRecord('x_kg_item');
if ((kgfixPlain.get)('x_kg_number', 'x_kg_2')) kgfixPlain.update();
var kgfixTag = new GlideRecord('x_kg_item');
if ((kgfixTag.get)('x_kg_number', 'x_kg_3')) kgfixTag.update`x_kg_reason`;
var kgfixEach = new GlideRecord('x_kg_item');
kgfixEach.addQuery('x_kg_state', 'x_kg_open');
kgfixEach.setLimit(10);
kgfixEach.query();
while ((kgfixEach.next)()) kgfixEach.update();
var kgfixLast = new GlideRecord('x_kg_item');
if (!(kgfixLast.get)('x_kg_number', 'x_kg_4')) return 'x_kg_not_found';
kgfixLast.update();
return kgfixLast.getUniqueValue();
