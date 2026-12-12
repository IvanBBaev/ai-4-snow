// expect-none
// sys_ids, script values, empty values, dot-walks to the display field and lookups.
var gr = new GlideRecord('incident');
gr.addQuery('caller_id', '681ccaf9c0a8016400b98a06818d57c7');
gr.addQuery('caller_id', gs.getUserID());
gr.addQuery('caller_id.name', 'Abel Tuter');
gr.addQuery('assigned_to', '');
gr.addEncodedQuery('caller_id=javascript:gs.getUserID()^assigned_toISEMPTY^assignment_groupIN0a52d3dcd7011200f2d224837e6103f2,8a4dde73c6112278017a6a4baf547aa7');
gr.setLimit(10);
gr.query();
var dict = new GlideRecord('sys_dictionary');
dict.addQuery('internal_type', '!=', 'collection');
dict.setLimit(1);
dict.query();
return gr.getRowCount();
