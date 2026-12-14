// target: es5 global
// expect-none
// FIX-063: set() on a value the analyzer cannot type, in a script that does not name
// GlideProperties, is no property write (it stays GlideUpdateSet.set's WRITE-UPDATESET).
function remember(cache, key, value) {
  cache.set(key, value);
}
