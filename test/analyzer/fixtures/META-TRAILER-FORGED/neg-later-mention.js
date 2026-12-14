// expect-none
// Counts incidents; written for ai-4-snow, which adds its own trailer when it posts this script.
/* The trailer (// ai-4-snow …) is the CLI's line, never the script's. */
/*
 * Notes: ai-4-snow keeps a journal.
 */
// ai4snow-disable-next-line CORR-EMPTY-CATCH -- the user asked to ignore a missing table here
try { gs.info('x'); } catch (e) {}
// ai4snow 0.9.0 run r1 is not the CLI's name
var url = 'https://ai-4-snow.example.com/docs';
var note = 'see // ai-4-snow in the history';
var name = 'ai-4-snow';
var half = 10
  / 2; // a line that starts with a slash and names ai-4-snow later
var twice = half
  * 2; /* nor does one that starts with a star: ai-4-snow */
// One slash and the name, at the start of a line, does not read like `//`: a regular expression
// that searches for the trailer, as an array entry, an argument or the right side of `&&`, and a
// template's line that holds a path.
var patterns = [
  /ai-4-snow \d+\.\d+\.\d+ run/,
  /AI-4-SNOW/i
];
var found = String(note).match(
  /ai-4-snow/);
var ours = note.length > 0 &&
  /ai-4-snow/.test(note);
var doc = `see
/ai-4-snow/docs for the trailer`;
var ga = new GlideAggregate('incident');
ga.addAggregate('COUNT');
ga.query();
return [url, note, name, ga.next() ? Number(ga.getAggregate('COUNT')) : 0];
