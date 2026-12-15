// target: es5 global
// expect-none
// In a script that names sn_atf as code, a member of a value the analyzer cannot type counts by a
// word only at the start or the end of a token of its name: a word inside one (truncated, trunkLine)
// is no start of tests.
var kgfixH = new sn_atf.TestHelper();
var kgfixData = JSON.parse(gs.getProperty('x_acme.atf.report', '{}'));
var kgfixCut = kgfixData.truncated;
var kgfixTrunk = kgfixData.trunkLine;
gs.info(kgfixCut, kgfixTrunk, kgfixH.getResults());
