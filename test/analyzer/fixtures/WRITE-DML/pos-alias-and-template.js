// target: es5 global
var gr = new GlideRecord('incident');
var alias = gr;
alias.applyTemplate('Template');
// expect: WRITE-DML@+1
alias.insert();
