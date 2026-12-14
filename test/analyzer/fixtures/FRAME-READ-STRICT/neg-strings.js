// options: frame
// expect-none
// Strings that only look like the forms: no colon after the keyword, another word, a URL, and a
// comment, which is no string: javascript:gs.getUserID() and __a4s here are not judged.
var notes = ['JavaScript is a language', 'javascript', 'Script: java', 'a4s', 'https://example.com/x'];
var gr = new GlideRecord('x_acme_task');
gr.addQuery('short_description', 'CONTAINS', 'javascript');
gr.setLimit(1);
gr.query();
return { notes: notes.join(' '), first: gr.next() };
