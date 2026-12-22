// expect-none
// B-029: sys_ids, the session user's, empty and script values, a name given to setDisplayValue,
// values the analyzer cannot read, a reference keyed by name and the global scope's sys_id.
var gr = new GlideRecord('incident');
if (gr.get('number', 'INC0010001')) {
  gr.setValue('assigned_to', '681ccaf9c0a8016400b98a06818d57c7');
  gr.caller_id = gs.getUserID();
  gr.assignment_group = '';
  gr.assigned_to = 'javascript:gs.getUserID()';
  gr.setDisplayValue('assigned_to', 'Beth Anglin');
  gr.assigned_to.setDisplayValue('Beth Anglin');
  gr.caller_id = A4S.params.caller;
  gr.update();
}
new GlideQuery('incident').where('active', true).updateMultiple({ assigned_to: '681ccaf9c0a8016400b98a06818d57c7' });
var d = new GlideRecord('sys_dictionary');
if (d.get('0a52d3dcd7011200f2d224837e6103f2')) {
  d.internal_type = 'string';
  d.update();
}
var s = new GlideRecord('sys_script_include');
if (s.get('8a4dde73c6112278017a6a4baf547aa7')) {
  s.sys_scope = 'global';
  s.update();
}
