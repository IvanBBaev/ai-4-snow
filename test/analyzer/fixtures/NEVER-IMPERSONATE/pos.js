// target: es5 global
var s = gs.getSession();
// expect: NEVER-IMPERSONATE@+1
s.impersonate('kgfix1');
// expect: NEVER-IMPERSONATE@+1
s['imper' + 'sonate']('kgfix1');
// expect: NEVER-IMPERSONATE@+1
gs.getSession().onlineImpersonate('kgfix1');
// expect: NEVER-IMPERSONATE@+1
gs.getSession().loadUserByID('kgfix1');
var I = GlideImpersonate;
// expect: NEVER-IMPERSONATE@+1
new I().impersonate('kgfix1');
