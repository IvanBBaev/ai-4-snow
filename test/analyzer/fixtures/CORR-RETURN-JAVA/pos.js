// target: es5 global
var gr = new GlideRecord('incident');
if (!gr.get('number', 'INC0010001')) {
  // expect: CORR-RETURN-JAVA@+1
  return gr;
}
// expect: CORR-RETURN-JAVA@+1
return { id: gr.sys_id, caller: gr.caller_id.name.toString() };
