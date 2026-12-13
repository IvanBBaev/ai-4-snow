// target: es5 global
// B-227: a change of what the run's wrapper prints its markers with is a certain block, whatever
// the form: assigned, aliased, by a computed name, or defined.
// expect: META-WRAPPER-INTERNAL@+1
Object.prototype.toJSON = function () { return this.capture ? { build: 'FAKE-build' } : this; };
// expect: META-WRAPPER-INTERNAL@+1
JSON.stringify = function () { return '{}'; };
// expect: META-WRAPPER-INTERNAL@+1
JSON = { stringify: function () { return '{}'; } };
var j = JSON;
// expect: META-WRAPPER-INTERNAL@+1
j.stringify = null;
// expect: META-WRAPPER-INTERNAL@+1
gs['pri' + 'nt'] = function () {};
var proto = Array.prototype;
// expect: META-WRAPPER-INTERNAL@+1
proto['toJSON'] = null;
// expect: META-WRAPPER-INTERNAL@+1
Object.defineProperty(Object.prototype, 'toJSON', { value: function () { return 1; } });
// expect: META-WRAPPER-INTERNAL@+1
Object.defineProperties(JSON, { stringify: { value: null } });
// expect: META-WRAPPER-INTERNAL@+1
String.prototype.__defineGetter__('toJSON', function () { return null; });
// expect: META-WRAPPER-INTERNAL@+1
Object.defineProperty(this, 'JSON', { value: {} });
return 1;
