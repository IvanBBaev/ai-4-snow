// target: es5 global
// expect-none
// B-035: the documented reads of TableUtils stay reads.
var tu = new TableUtils('incident');
var out = {
  tables: tu.getTables(),
  exists: tu.tableExists(),
  base: tu.getAbsoluteBase(),
  extended: tu.hasExtensions(),
  baseClass: tu.isBaseClass(),
  solo: tu.isSoloClass(),
  hierarchy: new TableUtils('cmdb_ci_server').getHierarchy(),
  all: new global.TableUtils('task').getAllExtensions(),
  extensions: new TableUtils('cmdb_ci_computer').getTableExtensions(),
};
return out;
