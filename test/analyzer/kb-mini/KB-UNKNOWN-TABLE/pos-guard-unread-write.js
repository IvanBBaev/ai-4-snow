// FIX-123: without `// options: write` too, a check that a table exists exempts no table the
// knowledge lacks in a script with a write the analyzer cannot rule out. A method called by a name
// it cannot read is such a write, and --allow runs it without --write (B-255's write mode).
// expect: KB-UNKNOWN-TABLE@+1
var gr = new GlideRecord('x_acme_new');
gr.addQuery('actve', false);
var m = ['delete', 'Multiple'].join('');
gr[m]();
return gr.isValid();
