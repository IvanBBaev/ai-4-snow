// target: es5 global
// expect-none
// Ordinary writes through a helper and a reference, beside a listed table's name in gs's log
// text and in an error's message only: those positions name no table.
function close(r) {
  r.setValue('state', 7);
  r.update();
}
var inc = new GlideRecord('incident');
if (!inc.get('abc')) throw new Error('cannot close: see sys_audit and the syslog');
close(inc);
var caller = inc.caller_id.getRefRecord();
caller.setValue('active', false);
caller.update();
gs.info('closed; details are in the syslog');
gs.log('the sys_audit rows show who closed it', 'x_acme');
// Composite keys and labels with a part the analyzer cannot read are no table argument.
function label(a, b, id, n) {
  var key = a + '_' + b;
  var other = `${a}_${b}`;
  return [key, other, id + '_done', n + 'px'];
}
gs.info(label(inc.getValue('number'), 'x', inc.getUniqueValue(), 3).join(','));
