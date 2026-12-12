// target: es5 global
// expect: CORR-CLIENT-API@+1
console.log('start');
// expect: CORR-CLIENT-API@+1
var value = g_form.getValue('state');
return value;
