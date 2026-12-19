// target: es2021 global
// B-035: a drop reached through the prototype or a copy of an instance. A member of the prototype
// that the class lists is the class's method, so its drop taken without a call is that drop where it
// is taken (FIX-106), its table unresolved, and a method taken without a call (tier X both) wherever
// it is kept; an object whose prototype or members come from an instance may be any object, so its
// drop is found by its name; Object.values hands out the instance's members. Reflect.apply runs what it is
// given with the instance as its receiver, a function the analyzer cannot type run on a platform object (FIX-285).
var tu = new TableUtils();
// expect: WRITE-SCHEMA@+1 EXEC-DYNAMIC-MEMBER@+1 EXEC-DYNAMIC-MEMBER@+2
var kgfixHeld = { d: TableUtils.prototype.drop };
Reflect.apply(kgfixHeld.d, tu, ['x_acme_tmp']);
// expect: WRITE-SCHEMA@+1 EXEC-DYNAMIC-MEMBER@+1 EXEC-DYNAMIC-MEMBER@+2
var kgfixList = [TableUtils.prototype.dropAndClean];
Reflect.apply(kgfixList[0], tu, ['x_acme_tmp']);
var kgfixGetter = {
  get d() {
    // expect: WRITE-SCHEMA@+1 EXEC-DYNAMIC-MEMBER@+1
    return TableUtils.prototype.dropTableAndExtensions;
  },
};
// expect: EXEC-DYNAMIC-MEMBER@+1
Reflect.apply(kgfixGetter.d, tu, ['x_acme_tmp']);
// expect: WRITE-SCHEMA@+1 EXEC-DYNAMIC-MEMBER@+1
TableUtils.prototype.getTables = TableUtils.prototype.drop;
var kgfixChild = { __proto__: TableUtils.prototype };
// expect: WRITE-SCHEMA@+1
kgfixChild.drop('x_acme_tmp');
var kgfixOther = {};
Object.setPrototypeOf(kgfixOther, tu);
// expect: WRITE-SCHEMA@+1
kgfixOther.dropAndClean('x_acme_tmp');
var kgfixCopy = { ...tu };
// expect: WRITE-SCHEMA@+1
kgfixCopy.dropTableAndExtensions('x_acme_tmp');
// expect: EXEC-DYNAMIC-MEMBER@+1 EXEC-DYNAMIC-MEMBER@+2
var kgfixValues = Object.values(tu);
Reflect.apply(kgfixValues[0], tu, ['x_acme_tmp']);
