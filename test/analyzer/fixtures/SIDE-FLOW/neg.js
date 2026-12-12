// target: es5 global
// expect-none
var flows = new GlideRecord('sys_hub_flow');
flows.addQuery('active', true);
flows.query();
