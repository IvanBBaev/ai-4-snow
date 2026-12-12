// target: es5 global
// expect: SIDE-FLOW@+1
sn_fd.FlowAPI.startFlow('x_acme.flow', inputs);
// expect: SIDE-FLOW@+1
sn_fd.FlowAPI.getRunner().subflow('x_acme.sub').inForeground().run();
// expect: SIDE-FLOW@+1
new Workflow().startFlow(wfId, current, 'insert', vars);
// expect: SIDE-FLOW@+1
workflow.scratchpad.done = true;
