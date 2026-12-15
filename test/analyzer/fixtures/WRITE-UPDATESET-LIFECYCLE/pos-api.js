// target: es5 global
// expect: WRITE-UPDATESET-LIFECYCLE@+1
var created = new GlideUpdateSet().create('x_acme fix');
var us = new GlideUpdateSet();
// expect: WRITE-UPDATESET-LIFECYCLE@+1
us.complete(setId);
// An uncatalogued class whose name holds UpdateSet, Upgrade, Backout or Commit fails closed.
// expect: WRITE-UPDATESET-LIFECYCLE@+1
var worker = new GlideUpdateSetWorker();
// expect: WRITE-UPDATESET-LIFECYCLE@+1
new SncBackoutHelper().backout(setId);
// expect: WRITE-UPDATESET-LIFECYCLE@+1
var previewer = new x_acme_tools.UpdateSetPreviewer();
// expect: WRITE-UPDATESET-LIFECYCLE@+1
global.UpgradeRunner.run();
// expect: WRITE-UPDATESET-LIFECYCLE@+1
var helper = CommitHelper;
// Every method of GlideUpdateManager2 but saveRecord (FIX-114).
// expect: WRITE-UPDATESET-LIFECYCLE@+1
new GlideUpdateManager2().loadXML(updateXml);
