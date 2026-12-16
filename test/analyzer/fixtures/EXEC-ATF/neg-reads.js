// target: es5 global
// expect-none
// Reads of the ATF tables and of the runner property, a test that the namespace exists, a string
// method whose name holds a word, and a call of the namespace's other members (an unknown effect).
var results = new GlideRecord('sys_atf_test_result');
results.addQuery('status', 'failure');
results.setLimit(10);
results.query();
var enabled = gs.getProperty('sn_atf.runner.enabled');
if (typeof sn_atf !== 'undefined' && enabled === 'true') gs.info('ATF is available');
while (results.next()) {
  var name = results.getValue('test');
  if (name && name.startsWith('x_acme')) gs.info(name);
}
sn_atf.TestHelper.getResults();
