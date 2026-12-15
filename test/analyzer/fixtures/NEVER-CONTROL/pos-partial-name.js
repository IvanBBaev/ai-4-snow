// target: es5 global
// FIX-048: the known start of the name says which row it may be.
// expect: NEVER-CONTROL@+1 WRITE-PROPERTY@+1
gs.setProperty('glide.rollback.' + A4S.params.name, 'x');
// expect: NEVER-CONTROL@+1 WRITE-PROPERTY@+1
GlideProperties.set('glide.script_processor.' + A4S.params.name, 'x');
