// target: es2021 global
// FIX-107: a tag reads what its call does; with ${…} the analyzer cannot read the name.
var cred = new GlideRecord('x_acme_vault');
cred.get(id);
// expect: DATA-SECRET-FIELD@+1
var key = cred.getValue`api_key`;
// expect: DATA-SECRET-FIELD@+1
var shown = cred.getDisplayValue`accessToken`;
// expect: DATA-SECRET-FIELD@+1
var element = cred.getElement`client_secret`.toString();
// expect: DATA-SECRET-FIELD@+1
var named = cred.getValue`${part}`;
// expect: DATA-SECRET-FIELD@+1
var namedElement = cred.getElement`${part}`.toString();
// expect: DATA-SECRET-FIELD@+1
new GlideQuery('x_acme_vault').where('active', true).select`u_token`.forEach(function (r) { gs.info(r.name); });
