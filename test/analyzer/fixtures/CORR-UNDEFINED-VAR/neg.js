// target: es5 global
// expect-none
var rows = [];
total = 0;
total += 1;
var util = new CleanupUtil();
var app = x_acme_app.Helper.run();
var gdt = new GlideDateTime();
var json = new global.JSON();
if (typeof legacyHelper !== 'undefined') legacyHelper.run();
var active = typeof pm !== 'undefined' && pm.isActive('com.glide.domain');
var args = Array.prototype.slice.call(arguments);
rows.push(String(total), util, app, gdt, json, active, args, A4S.params.x);
return rows;
