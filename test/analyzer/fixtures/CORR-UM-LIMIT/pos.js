// target: es5 global
// setLimit() or chooseWindow() on the record of an updateMultiple() does not bound the write.
var gr = new GlideRecord('incident');
gr.addQuery('active', false);
// expect: CORR-UM-LIMIT@+1
gr.setLimit(100);
gr.setValue('state', 7);
gr.updateMultiple();

var win = new GlideRecord('incident');
win.addQuery('active', false);
// expect: CORR-UM-LIMIT@+1
win.chooseWindow(0, 50);
win.setValue('state', 7);
win.updateMultiple.call(win);

// Through a plain alias, and run another way.
var page = new GlideRecord('problem');
var alias = page;
page.addQuery('active', false);
// expect: CORR-UM-LIMIT@+1
alias.setLimit.call(alias, 10);
page.setValue('state', 4);
page.updateMultiple();
return 1;
