// options: frame
// A field set on a queried record: a write's preparation, refused like the write.
var gr = new GlideRecord('x_acme_task');
gr.get('62826bf03710200044e0bfc8bcbe5df1');
// expect: FRAME-READ-STRICT@+1
gr.short_description = 'checked';
return gr.getValue('short_description');
