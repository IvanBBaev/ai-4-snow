// target: es5 global
var custom = new GlideRecord('u_custom_table');
// expect: WRITE-UPDATESET@+1
custom.insert();
var dynamic = new GlideRecord(tableName);
// expect: WRITE-UPDATESET@+1
dynamic.insert();
