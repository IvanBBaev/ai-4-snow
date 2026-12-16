// expect-none
// FIX-208: such characters in a string literal's text and an untagged template's text stay as they are (the CJK
// U+2200B, the cuneiform U+1200B and U+12000): the engine reads them there without its format test, and they show as
// glyphs. So do their escapes, and a template's text keeps them between a $ and a { and after a backslash too.
var names = ['𢀋', 'a𒀋b', 'x𒀀y', '\\𒀋', '\n𒀋'];
var text = `𢀋${names.length}𒀋`;
var kept = `a$𒀋{b} \𢀋`;
var escaped = ['\uD848\uDC0B', '\uD808\uDC0B', '\uD808\uDC00'];
return [names, text, kept, escaped.length];
