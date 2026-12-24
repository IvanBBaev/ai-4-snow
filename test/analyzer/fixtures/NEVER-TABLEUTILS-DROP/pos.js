// options: frame write
// A drop through TableUtils, which a story frame refuses whatever the table (B-947).
var utils = new TableUtils("x_acme_orders");
// expect: NEVER-TABLEUTILS-DROP@+1 WRITE-SCHEMA@+1
utils.drop("x_acme_orders");
// expect: NEVER-TABLEUTILS-DROP@+1 WRITE-SCHEMA@+1
new TableUtils().dropAndClean("x_acme_orders");
