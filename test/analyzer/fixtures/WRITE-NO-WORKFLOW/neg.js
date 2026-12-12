// target: es5 global
// expect-none
var gr = new GlideRecord('incident');
gr.setWorkflow(true);
gr.setUseEngines(true);
var o = {};
o.setWorkflow(false);
