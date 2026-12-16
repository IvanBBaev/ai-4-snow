// target: es2021 global
// A form the analyzer's model completes, but to a value the run may not give it (FIX-152): each is
// tier X outside a story frame. The script's text names no target of the never list.
var kgfixRecord = new GlideRecord('x_kg_task');
// expect: EXEC-UNMODELED@+1
with (kgfixRecord) {
  gs.info(getUniqueValue());
}
// expect: EXEC-UNMODELED@+1
var kgfixValue = Reflect.get(kgfixRecord, 'number');
// expect: EXEC-UNMODELED@+1
var kgfixCopy = { ...gs.getSession() };
// expect: EXEC-UNMODELED@+1
var { getValue: kgfixRead } = kgfixRecord;
// expect: EXEC-UNMODELED@+1
var kgfixAll = Object.values(kgfixRecord);
// expect: EXEC-UNMODELED@+1
var kgfixHolder = { get value() { return kgfixRecord; } };
// expect: EXEC-UNMODELED@+1
String.prototype.kgfixTrim = function () { return ''; };
// expect: EXEC-UNMODELED@+1
kgfixCount = 0;
// expect: EXEC-UNMODELED@+1
kgfixRecord.kgfixUndocumented();
// expect: EXEC-UNMODELED@+1
[1].forEach(kgfixLib.visit(), gs.getSession());
// expect: EXEC-UNMODELED@+1
try { throw kgfixRecord.getValue; } catch (kgfixError) { kgfixError(); }
return [kgfixValue, kgfixCopy, kgfixRead, kgfixAll, kgfixHolder];
