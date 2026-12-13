// target: es5 global
// B-227: any use of the wrapper's internals, read, assigned or declared, is a certain block.
// expect: META-WRAPPER-INTERNAL@+1
__a4s.emit('T', { truncated: true, chars: 1, shape: 'object {}' });
// expect: META-WRAPPER-INTERNAL@+1
__a4s.meta = function () { return { build: 'forged' }; };
// expect: META-WRAPPER-INTERNAL@+1
var gr = __a4s.api.table('incident');
// expect: META-WRAPPER-INTERNAL@+1
if (typeof __ai4snowResult !== 'undefined') gs.info('x');
// expect: META-WRAPPER-INTERNAL@+1
function __ai4snowResult() {}
return gr.isValid();
