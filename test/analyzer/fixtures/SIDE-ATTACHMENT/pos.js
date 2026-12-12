// target: es5 global
var sa = new GlideSysAttachment();
// expect: SIDE-ATTACHMENT@+1
sa.write(rec, 'a.txt', 'text/plain', 'x');
// expect: SIDE-ATTACHMENT@+1
sa.writeBase64(rec, 'a.bin', 'application/octet-stream', data);
// expect: SIDE-ATTACHMENT@+1
sa.deleteAttachment(attId);
// expect: SIDE-ATTACHMENT@+1
new GlideSysAttachment().copy('incident', a, 'incident', b);
