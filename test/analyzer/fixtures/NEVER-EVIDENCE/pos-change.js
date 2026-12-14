// target: es5 global
var audit = new GlideRecord('sys_audit');
audit.addQuery('tablename', 'x_acme_request');
// expect: NEVER-EVIDENCE@+1
audit.deleteMultiple();
var upper = new GlideRecord('SYS_AUDIT_DELETE');
upper.get('documentkey', 'abc');
// expect: NEVER-EVIDENCE@+1
upper.deleteRecord();
var name = 'sys_' + 'history_line';
var line = new GlideRecord(name);
line.addQuery('set', 'abc');
line.query();
while (line.next()) {
  line.setValue('newvalue', 'x');
  // expect: NEVER-EVIDENCE@+1
  line.update();
}
var log = new GlideRecordSecure('syslog');
log.addQuery('source', 'x_acme');
// expect: NEVER-EVIDENCE@+1
log.deleteMultiple();
// expect: NEVER-EVIDENCE@+1
new GlideQuery('sys_script_execution_history').where('sys_id', 'abc').deleteMultiple();
var rollback = new GlideRecord('sys_rollback_context');
rollback.addQuery('state', 'ready');
rollback.setValue('state', 'x');
// expect: NEVER-EVIDENCE@+1
rollback.updateMultiple();
var xml = new GlideRecord('sys_update_xml');
xml.get('abc');
// expect: NEVER-EVIDENCE@+1
xml.deleteRecord();
// expect: NEVER-EVIDENCE@+1
var versions = new GlideMultipleDelete('sys_update_version');
versions.addQuery('name', 'x_acme_widget');
versions.execute();
var mail = new GlideAggregate('sys_email_log');
mail.addQuery('email', 'abc');
// expect: NEVER-EVIDENCE@+1
mail.deleteMultiple();
var transactions = new GlideRecord('syslog_transaction');
transactions.addQuery('url', 'x');
transactions.setValue('url', 'y');
// expect: NEVER-EVIDENCE@+1
transactions.updateMultiple();
