// target: es2021 global
// FIX-107: a tag reads what its call does; with ${…} the analyzer cannot read the name.
// expect: DATA-SECRET-PROPERTY@+1
var smtp = gs.getProperty`glide.smtp.password`;
// expect: DATA-SECRET-PROPERTY@+1
var chained = (gs?.getProperty)`glide.smtp.password`;
// expect: DATA-SECRET-PROPERTY@+1
var named = gs.getProperty`glide.smtp.${part}`;
var read = gs.getProperty;
// expect: DATA-SECRET-PROPERTY@+1
var aliased = read`glide.smtp.password`;
// expect: DATA-SECRET-PROPERTY@+1
var applied = Reflect.apply(gs.getProperty, gs, ['glide.smtp.password']);
