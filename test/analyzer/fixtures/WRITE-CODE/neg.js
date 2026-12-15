// target: es5 global
// expect-none
var si = new GlideRecord('sys_script_include');
si.addQuery('active', true);
si.setLimit(5);
si.query();
var widgets = new GlideAggregate('sp_widget');
widgets.addAggregate('COUNT');
widgets.query();
var inc = new GlideRecord('incident');
if (inc.get('abc')) inc.update();
var section = new GlideRecord('sys_ui_section');
if (section.get('abc')) section.update();
