// target: es5 global
// expect-none
var wo = new GlideRecord('x_acme_wo_order');
wo.initialize();
wo.u_priority = 2;
wo.insert();
