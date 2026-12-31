// target: es5 global
// expect-none
var gone = new GlideRecord('sysevent');
gone.addQuery('name', 'x');
gone.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
gone.deleteMultiple();
var queued = new GlideRecord('ecc_queue');
queued.addEncodedQuery('state=ready^sys_created_onRELATIVEGT@hour@ago@1');
queued.setValue('state', 'processed');
queued.updateMultiple();
new GlideQuery('sysevent').where('sys_created_on', '>=', gs.hoursAgoStart(1)).deleteMultiple();
new GlideQuery('ecc_queue').where('sys_created_on', '>', gs.hoursAgoStart(1)).updateMultiple({ state: 'processed' });
// A write of one row runs no query over the table.
var one = new GlideRecord('ecc_queue');
if (one.get(A4S.params.id)) one.deleteRecord();
