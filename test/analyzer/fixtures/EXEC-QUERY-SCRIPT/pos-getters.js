// target: es5 global
// A getter of a record gives field data only while nothing in the script can have defined a
// function under its name and A4S is left alone: a getter it replaces or puts on an object of its
// own gives back what it gets. A record's table name is the text it was created with.
var x_kg = new GlideRecord('x_kg_table');
var x_kg_r = new GlideRecord('x_kg_table');
x_kg_r.getDisplayValue = function (x_kg_s) {
  return x_kg_s;
};
// expect: EXEC-QUERY-SCRIPT@+1
x_kg.addEncodedQuery('x_kg_field=j' + x_kg_r.getDisplayValue('avascript:kgfix()'));
var x_kg_t = new GlideRecord('avascript:kgfix()');
// expect: EXEC-QUERY-SCRIPT@+1
x_kg.addEncodedQuery('x_kg_field=j' + x_kg_t.getTableName());
x_kg_r.x_kg_f = {
  getValue: function (x_kg_s) {
    return x_kg_s;
  },
};
// expect: EXEC-QUERY-SCRIPT@+1
x_kg.addEncodedQuery(x_kg_r.x_kg_f.getValue('x_kg_field=javasc') + 'ript:kgfix()');
A4S.table = function () {
  return {
    getValue: function (x_kg_s) {
      return x_kg_s;
    },
  };
};
// expect: EXEC-QUERY-SCRIPT@+1
x_kg.addEncodedQuery(A4S.table('x_kg_t').getValue('x_kg_field=javasc') + 'ript:kgfix()');
x_kg.query();
