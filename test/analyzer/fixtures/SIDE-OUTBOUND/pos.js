// target: es5 global
// expect: SIDE-OUTBOUND@+1
var r = new sn_ws.RESTMessageV2();
r.setEndpoint('https://example.invalid/api');
// expect: SIDE-OUTBOUND@+1
var response = r.execute();
// expect: SIDE-OUTBOUND@+1
var legacy = new GlideHTTPRequest('https://example.invalid');
