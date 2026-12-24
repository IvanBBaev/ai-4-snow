// options: frame
// A read of the same class drops nothing.
// expect-none
var utils = new TableUtils("x_acme_orders");
return String(utils.tableExists());
