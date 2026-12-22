// expect-none
// B-029: stored values as text and as numbers, a label given to setDisplayValue, empty and
// script values, values the analyzer cannot read, fields without choices.
var gr = new GlideRecord('incident');
if (gr.get('number', 'INC0010001')) {
  gr.setValue('state', '7');
  gr.state = 6;
  gr.priority.setValue(2);
  gr.category = 'software';
  gr.setDisplayValue('state', 'Closed');
  gr.state.setDisplayValue('Closed');
  gr.category = '';
  gr.state = 'javascript:gs.getProperty("x_acme.state")';
  gr.state = A4S.params.state;
  gr.short_description = 'Closed';
  gr.state += '';
  gr.update();
}
new GlideQuery('incident').where('active', true).updateMultiple({ state: '7', priority: 3 });
new GlideQuery('incident').insert({ state: A4S.params.state, category: 'network' });
