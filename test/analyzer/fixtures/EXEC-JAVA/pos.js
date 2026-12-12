// target: es5 global
// expect: EXEC-JAVA@+1
var file = new Packages.java.io.File('/etc/passwd');
// expect: EXEC-JAVA@+1
var now = java.lang.System.currentTimeMillis();
// expect: EXEC-JAVA@+1
var imp = new JavaImporter(Packages.java.util);
// expect: EXEC-JAVA@+1
var cls = gr.getClass().forName('java.lang.Runtime');
