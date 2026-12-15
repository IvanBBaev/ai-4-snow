// target: es5 global
// A table name in any letter case is the same table (FIX-096).
// expect: DATA-CREDENTIAL-TABLE@+1
var basic = new GlideRecord('SYS_AUTH_PROFILE_BASIC');
// expect: DATA-CREDENTIAL-TABLE@+1
var oauth = new GlideQuery('OAuth_Entity').select('name').toArray(10);
