// target: es5 global
// A name the analyzer cannot resolve may be a switching one.
// expect: WRITE-UPDATESET-SWITCH@+1
new GlideQuery('sys_user_preference').insert({ user: gs.getUserID(), name: preferenceName, value: setId });
