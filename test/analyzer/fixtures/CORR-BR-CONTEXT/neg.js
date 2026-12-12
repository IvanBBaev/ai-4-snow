// target: es5 global
// expect-none
var current = new GlideRecord('incident');
current.get('number', 'INC0010001');
var email = current.caller_id.email.toString();
if (typeof previous !== 'undefined') gs.info(previous.state);
return email;
