// options: write
// FIX-123: with --write a check that a table exists exempts no table the knowledge lacks, wherever
// it sits: each fragment is reported as the unchecked one is.
// expect: KB-UNKNOWN-TABLE@+1
var plain = new GlideRecord('x_acme_new');
if (gs.tableExists('x_acme_other')) {
  // expect: KB-UNKNOWN-TABLE@+1
  var checked = new GlideRecord('x_acme_other');
}
// expect: KB-UNKNOWN-TABLE@+1
var probe = new GlideRecord('x_acme_third');
if (!probe.isValid()) return;
// expect: KB-UNKNOWN-TABLE@+1
var later = new GlideRecord('x_acme_fourth');
var valid = later.isValid();
