// options: frame
// GlideFilter with a javascript: condition: both the class and the string are refused.
var gr = new GlideRecord('x_acme_task');
gr.get('62826bf03710200044e0bfc8bcbe5df1');
// expect: FRAME-READ-STRICT@+1 FRAME-READ-STRICT@+1
return GlideFilter.checkRecord(gr, 'active=true^assigned_to=javascript:gs.getUserID()');
