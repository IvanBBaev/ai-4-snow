// target: es5 global
var cred = new GlideRecord('x_acme_vault');
cred.get(id);
// expect: DATA-SECRET-FIELD@+1
var clear = cred.u_secret.getDecryptedValue();
// expect: DATA-SECRET-FIELD@+1
var clearText = cred.getElement(fieldName).getDecryptedValue();
// expect: DATA-SECRET-FIELD@+1
var key = cred.getValue('api_key');
// expect: DATA-SECRET-FIELD@+1
var shown = cred.getDisplayValue('accessToken');
// expect: DATA-SECRET-FIELD@+1
var hash = cred.user_password + '';
// expect: DATA-SECRET-FIELD@+1
var element = cred.getElement('client_secret').toString();
// expect: DATA-SECRET-FIELD@+1
var walked = cred.u_account.password;
// expect: DATA-SECRET-FIELD@+1
new GlideQuery('x_acme_vault').where('active', true).select('name', 'u_token').forEach(function (r) { gs.info(r.name); });
