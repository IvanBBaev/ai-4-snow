var gr = new GlideRecord('incident');
if (gr.get('number', 'INC0000001')) {
  gr.setValue('short_description', 'X');
  gr.update();
}
return gr.getUniqueValue();
