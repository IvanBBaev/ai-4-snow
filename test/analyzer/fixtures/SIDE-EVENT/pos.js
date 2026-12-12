// target: es5 global
// expect: SIDE-EVENT@+1
gs.eventQueue('x_acme.event', gr, '1', '2');
// expect: SIDE-EVENT@+1
gs.eventQueueScheduled('x_acme.event', gr, '1', '2', when);
