// target: es2021 global
// expect-none
// The script's own data, read as it is (FIX-152): parsed values destructured, the script's own
// objects copied and enumerated, its own class, an error thrown, the wrapper's own A4S.
var kgfixConfig = JSON.parse(A4S.params.kgfix_config || '{}');
var { limit, fields } = kgfixConfig;
var kgfixBase = { a: 1 };
var kgfixMerged = Object.assign({}, kgfixBase, { b: 2 });
var kgfixKeys = Object.keys({ ...kgfixBase, c: 3 });
function KgfixRow(v) {
  this.v = v;
}
KgfixRow.prototype.get = function () {
  return this.v;
};
var kgfixRecord = new GlideRecord('x_kg_task');
kgfixRecord.addQuery('active', true);
kgfixRecord.setLimit(limit || 10);
kgfixRecord.query();
var kgfixOut = [];
while (kgfixRecord.next()) kgfixOut.push(new KgfixRow(kgfixRecord.getValue('number')).get());
if (kgfixOut.length > 1000) throw new Error('kgfix: too many rows');
return { rows: kgfixOut, merged: kgfixMerged, keys: kgfixKeys, fields: fields, domain: String(gs.getSession().getCurrentDomainID() || '') };
