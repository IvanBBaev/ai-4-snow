// target: es5 global
// expect: DATA-SECRET-PROPERTY@+1
var smtp = gs.getProperty('glide.email.password');
// expect: DATA-SECRET-PROPERTY@+1
var key = gs.getProperty('x_acme.app.api_key', '');
// expect: DATA-SECRET-PROPERTY@+1
var secret = gs.getProperty('x_acme.' + 'clientSecret');
