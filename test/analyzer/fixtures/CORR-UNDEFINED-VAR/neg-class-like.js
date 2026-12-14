// target: es5 global
// expect-none
// A class named like the variable that holds its instance is not a typo of that variable.
var gr = new GlideRecord('change_request');
if (!gr.get(A4S.params.id)) return null;
var changeRequest = new ChangeRequest(gr);
var ciUtils = new CIUtils();
var helper = new Helper();
return [typeof changeRequest, typeof ciUtils, typeof helper];
