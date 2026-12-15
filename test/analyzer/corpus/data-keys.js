// Summaries whose keys are named like catalogued write methods that only a prefix row matches:
// dropdown, dropped, activated and flushed. Such a word is not a method kept where it is taken, nor,
// when only TableUtils' drop row matches it, one handed straight to a function.
var rows = [];
function addField(field) {
  rows.push({ name: field.name, dropdown: field.dropdown });
  rows.push(field.dropdown);
  gs.info(field.dropped);
  return String(field.dropdown);
}
function stateOf(plugin) {
  var state = { id: plugin.id, activated: plugin.activated };
  return state;
}
function cacheState(cache) {
  return { flushed: cache.flushed, size: cache.size };
}
var label = addField({ name: 'state', dropdown: 'Open', dropped: false });
return {
  label: label,
  rows: rows,
  plugin: stateOf({ id: 'com.acme.x', activated: true }),
  cache: cacheState({ flushed: false, size: 0 }),
};
