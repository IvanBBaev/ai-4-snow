// options: write
// Outside a story frame the drop keeps its tier X rule alone.
var utils = new TableUtils("x_acme_orders");
// expect: WRITE-SCHEMA@+1
utils.drop("x_acme_orders");
