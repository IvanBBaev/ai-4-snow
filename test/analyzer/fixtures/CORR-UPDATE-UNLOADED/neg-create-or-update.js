// target: es5 global
// expect-none
// Create or update, the not-found branch first: an unload in the branch that excludes the write,
// or in one that always leaves before it (return, throw, a break out of the write's switch, a
// continue to the write's loop), cannot run between the get() and the update().
function kgfixElse(kgfixNumber) {
  var kgfixRecord = new GlideRecord('x_kg_item');
  if (!kgfixRecord.get('x_kg_number', kgfixNumber)) {
    kgfixRecord.initialize();
    kgfixRecord.insert();
  } else {
    kgfixRecord.update();
  }
}
function kgfixReturn(kgfixNumber) {
  var kgfixRecord = new GlideRecord('x_kg_item');
  if (!kgfixRecord.get('x_kg_number', kgfixNumber)) {
    kgfixRecord.initialize();
    kgfixRecord.setValue('x_kg_number', kgfixNumber);
    return kgfixRecord.insert();
  }
  kgfixRecord.setValue('x_kg_state', 'x_kg_done');
  kgfixRecord.update();
  return kgfixRecord.getUniqueValue();
}
function kgfixThrow(kgfixNumber) {
  var kgfixRecord = new GlideRecord('x_kg_item');
  if (!kgfixRecord.get('x_kg_number', kgfixNumber)) {
    kgfixRecord.initialize();
    throw new Error('x_kg_missing');
  }
  kgfixRecord.update();
}
function kgfixElseIf(kgfixNumber, kgfixForce) {
  var kgfixRecord = new GlideRecord('x_kg_item');
  if (!kgfixRecord.get('x_kg_number', kgfixNumber)) {
    kgfixRecord.newRecord();
    kgfixRecord.insert();
  } else if (kgfixForce) {
    kgfixRecord.update();
  }
}
function kgfixTry(kgfixNumber) {
  var kgfixRecord = new GlideRecord('x_kg_item');
  try {
    if (!kgfixRecord.get('x_kg_number', kgfixNumber)) {
      kgfixRecord.initialize();
      return kgfixRecord.insert();
    }
    kgfixRecord.update();
  } catch (kgfixError) {
    gs.error(kgfixError);
  }
}
function kgfixChoice(kgfixNumber, kgfixFresh) {
  var kgfixRecord = new GlideRecord('x_kg_item');
  if (kgfixRecord.get('x_kg_number', kgfixNumber)) {
    kgfixFresh ? kgfixRecord.initialize() : kgfixRecord.update();
  }
}
function kgfixSwitch(kgfixNumber, kgfixKind) {
  var kgfixRecord = new GlideRecord('x_kg_item');
  if (kgfixRecord.get('x_kg_number', kgfixNumber)) {
    switch (kgfixKind) {
      case 'x_kg_a':
        if (kgfixNumber === 'x_kg_reset') {
          kgfixRecord.initialize();
          break;
        }
        kgfixRecord.update();
    }
  }
}
var kgfixNumbers = ['x_kg_1', 'x_kg_2'];
var kgfixEach = new GlideRecord('x_kg_item');
for (var kgfixI = 0; kgfixI < kgfixNumbers.length; kgfixI++) {
  if (!kgfixEach.get('x_kg_number', kgfixNumbers[kgfixI])) {
    kgfixEach.initialize();
    kgfixEach.insert();
  } else {
    kgfixEach.update();
  }
}
var kgfixRows = new GlideRecord('x_kg_item');
kgfixRows.query();
while (kgfixRows.next()) {
  if (kgfixRows.getValue('x_kg_state') === 'x_kg_skip') {
    kgfixRows.initialize();
    continue;
  }
  kgfixRows.update();
}
return [
  kgfixElse('x_kg_1'),
  kgfixReturn('x_kg_2'),
  kgfixThrow('x_kg_3'),
  kgfixElseIf('x_kg_4', true),
  kgfixTry('x_kg_5'),
  kgfixChoice('x_kg_6', false),
  kgfixSwitch('x_kg_7', 'x_kg_a'),
];
