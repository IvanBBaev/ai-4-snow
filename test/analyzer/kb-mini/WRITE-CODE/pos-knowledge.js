// target: es5 global
// The knowledge gives x_acme_wo_rule a script field (internal_type script_plain): a code table (B-259).
var rule = new GlideRecord('x_acme_wo_rule');
rule.initialize();
rule.u_name = 'Route';
rule.u_script = 'gs.info(1);';
// expect: WRITE-CODE@+1
rule.insert();
var si = new GlideRecord('sys_script_include');
si.get('abc');
si.active = false;
// expect: WRITE-CODE@+1
si.update();
