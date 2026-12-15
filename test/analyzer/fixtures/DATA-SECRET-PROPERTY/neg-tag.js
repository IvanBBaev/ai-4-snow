// target: es2021 global
// expect-none
var uri = gs.getProperty`glide.servlet.uri`;
var read = gs.getProperty;
var aliased = read`glide.servlet.uri`;
var applied = Reflect.apply(gs.getProperty, gs, ['glide.servlet.uri']);
var dynamic = Reflect.apply(gs.getProperty, gs, [propertyName]);
var own = config.getProperty`x_acme.password`;
