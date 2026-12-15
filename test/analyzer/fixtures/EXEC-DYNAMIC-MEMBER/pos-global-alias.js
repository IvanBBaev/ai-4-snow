// target: es5 global
var g = global;
// expect: EXEC-DYNAMIC-MEMBER@+1
var a = g[name];
var top = this;
var same = top;
// expect: EXEC-DYNAMIC-MEMBER@+1
same['x_kg_flag'] = 1;
this.held = this;
// expect: EXEC-DYNAMIC-MEMBER@+1
held.gs.info('x');
