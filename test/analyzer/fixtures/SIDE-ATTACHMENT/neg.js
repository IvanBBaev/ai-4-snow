// target: es5 global
// expect-none
var sa = new GlideSysAttachment();
var body = sa.getContent(att);
var b64 = sa.getContentBase64(att);
return body + b64;
