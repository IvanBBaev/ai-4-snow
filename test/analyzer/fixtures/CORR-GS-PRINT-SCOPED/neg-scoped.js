// target: es5 scoped
// expect-none
gs.info('hello');
var printer = { print: function () {} };
printer.print();
return 1;
