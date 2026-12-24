// target: es5 global
var log = new GlideRecord('syslog');
log.initialize();
log.setValue('message', 'x');
// expect: WRITE-LOG-INSERT@+1
log.insert();
var alias = log;
// expect: WRITE-LOG-INSERT@+1
alias.insert();
var tx = new GlideRecordSecure('syslog_transaction');
tx.initialize();
// expect: WRITE-LOG-INSERT@+1
tx['ins' + 'ert']();
var name = 'sys' + 'log_app_scope';
var app = new GlideRecord(name);
app.initialize();
// expect: WRITE-LOG-INSERT@+1
A4S.mustInsert(app);
// expect: WRITE-LOG-INSERT@+1
new GlideQuery('syslog').insert({ message: 'x' });
