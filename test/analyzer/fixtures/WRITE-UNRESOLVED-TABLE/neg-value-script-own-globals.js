// target: es5 global
// expect-none
// FIX-265: the script changes no global, so its query's javascript: values' writes on literal tables
// keep their verdict (B-018's EXEC-QUERY-SCRIPT), their own variables too where they give no name a
// value at their top (another value's script reads the global object's names).
var kgfixCount = 1;
function kgfixPlus(a) { return a + 1; }
var r = new GlideRecord('x_acme_request');
r.short_description = 'kgfix';
kgfixCount = kgfixPlus(kgfixCount);
if (typeof GlideRecord !== 'undefined' && r instanceof GlideRecord) gs.info('kgfix');
var q = new GlideRecord('x_acme_request');
q.addEncodedQuery("sys_id=javascript:(function () { var g = new GlideRecord('x_acme_request'); g.deleteMultiple(); })(); ''");
q.addEncodedQuery("sys_id=javascript:new TableUtils('x_acme_tmp').drop(); ''");
q.query();
