// target: es5 global
// expect: NEVER-TABLE-ACCESS@+1
new GlideQuery('sys_db_object').where('name', 'x_acme_request').update({ caller_access: '2', label: 'Request' });
