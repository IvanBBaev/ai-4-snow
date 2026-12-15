// target: es5 global
var si = new GlideRecord('sys_script_include');
si.get(id);
si.script = 'var x = 1;';
// expect: WRITE-CODE@+1
si.update();
var w = new GlideRecord('sp_widget');
w.initialize();
w.name = 'x_acme_widget';
// expect: WRITE-CODE@+1
w.insert();
// expect: WRITE-CODE@+1
new GlideQuery('sys_ui_policy').where('table', 'incident').deleteMultiple();
var action = new GlideRecord('sys_ui_action');
action.get(id);
action.active = false;
// expect: WRITE-CODE@+1
action.update();
var choice = new GlideRecord('sys_choice');
choice.initialize();
choice.name = 'incident';
// expect: WRITE-CODE@+1
choice.insert();
var client = new GlideRecord('catalog_script_client');
client.get(id);
// expect: WRITE-CODE@+1
client.deleteRecord();
// A child table of a listed code table (review round 1): sp_header_footer extends sp_widget.
var header = new GlideRecord('sp_header_footer');
header.get(id);
header.script = 'data.x = 1;';
// expect: WRITE-CODE@+1
header.update();
