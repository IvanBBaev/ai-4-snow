// options: frame
// GlideScopedEvaluator runs a script stored in a record.
var gr = new GlideRecord('x_acme_task');
gr.get('62826bf03710200044e0bfc8bcbe5df1');
// expect: FRAME-READ-STRICT@+1
var evaluator = new GlideScopedEvaluator();
return evaluator.evaluateScript(gr, 'u_condition', null);
