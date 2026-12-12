// target: es5 global
// expect: DATA-CREDENTIAL-TABLE@+1
var basic = new GlideRecord('sys_auth_profile_basic');
// expect: DATA-CREDENTIAL-TABLE@+1
var oauth = new GlideRecordSecure('oauth_entity_profile');
// expect: DATA-CREDENTIAL-TABLE@+1
var certs = new GlideQuery('sys_certificate').select('name').toArray(10);
var T = 'discovery_credentials';
// expect: DATA-CREDENTIAL-TABLE@+1
var cred = new GlideRecord(T);
