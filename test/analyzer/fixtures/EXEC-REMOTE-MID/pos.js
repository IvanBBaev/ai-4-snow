// target: es5 global
var q = new GlideRecord('ecc_queue');
q.initialize();
q.agent = 'mid.server.x_acme';
q.topic = 'Command';
// expect: EXEC-REMOTE-MID@+1
q.insert();
// expect: EXEC-REMOTE-MID@+1
new GlideQuery('ecc_queue').where('state', 'ready').updateMultiple({ state: 'processed' });
var agent = new GlideRecord('ecc_agent');
agent.get(agentId);
agent.validated = true;
// expect: EXEC-REMOTE-MID@+1
agent.update();
// expect: EXEC-REMOTE-MID@+1
var md = new GlideMultipleDelete('ecc_agent_property');
// The platform's MID probe helper inserts into ecc_queue (review round 1).
// expect: EXEC-REMOTE-MID@+1
var probe = new JavascriptProbe('mid.server.x_acme');
probe.setName('x_acme probe');
probe.setJavascript('var r = 1;');
probe.create();
