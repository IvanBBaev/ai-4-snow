// target: es5 global
// expect-none
// Strings that look for javascript: values, or name one without a script, run nothing.
var dict = new GlideRecord('sys_dictionary');
dict.addQuery('reference_qual', 'STARTSWITH', 'javascript');
dict.setLimit(100);
dict.query();
var scripted = [];
while (dict.next()) {
  var qual = dict.getValue('reference_qual') || '';
  if (qual.indexOf('javascript:') === 0 || qual.substring(0, 11) == 'JAVASCRIPT:') scripted.push(qual.replace('javascript:', ''));
}
gs.info('scripted qualifiers: ' + scripted.length);
return scripted;
