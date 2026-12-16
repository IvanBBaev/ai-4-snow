// target: es5 global
// expect-none
// Reads of ATF results in a script that names sn_atf only inside a string, the runner property's:
// the namespace is not named as code, so the members of values the analyzer cannot type are not
// judged by its words (start_time, run_time, runCount, processed, truncated).
var kgfixEnabled = gs.getProperty('sn_atf.runner.enabled');
function kgfixSummary(row) {
  var started = row.start_time;
  var took = row.run_time;
  return started + ' ' + took + ' ' + row.processed;
}
var kgfixRes = new GlideRecord('sys_atf_test_result');
kgfixRes.addQuery('status', 'failure');
kgfixRes.setLimit(10);
kgfixRes.query();
var kgfixRows = [];
while (kgfixRes.next()) kgfixRows.push({ start_time: kgfixRes.getValue('start_time'), runCount: 1, line: kgfixSummary(kgfixRes) });
for (var i = 0; i < kgfixRows.length; i++) {
  var kgfixFirst = kgfixRows[i].start_time;
  gs.info(kgfixFirst, kgfixRows[i].runCount);
}
var kgfixParsed = JSON.parse(kgfixRows.length ? '{"start_time":"x","runCount":1,"truncated":false}' : '{}');
var kgfixStarted = kgfixParsed.start_time;
var kgfixRuns = kgfixParsed.runCount;
var kgfixCut = kgfixParsed.truncated;
kgfixRows.forEach(function (r) {
  gs.info(r.run_time, r.processed, r.truncated);
});
gs.info(kgfixEnabled, kgfixStarted, kgfixRuns, kgfixCut);
