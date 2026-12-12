// target: es5 global
// expect: SIDE-EMAIL@+1
var mail = new GlideEmailOutbound();
// expect: SIDE-EMAIL@+1
gs.eventQueue('x_acme.notification.send', current, gs.getUserID());
var e = new GlideRecord('sys_email');
// expect: SIDE-EMAIL@+1 WRITE-SECURITY-TABLE@+1
e.insert();
