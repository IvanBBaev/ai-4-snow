// target: es5 global
// expect: CORR-BR-CONTEXT@+1
var number = current.getValue('number');
// expect: CORR-BR-CONTEXT@+1
if (previous.state != 2) gs.info('changed');
return number;
