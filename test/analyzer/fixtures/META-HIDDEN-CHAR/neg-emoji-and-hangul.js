// expect-none
// Pictographs without a variation selector, Hangul syllables and conjoining letters that are no
// fillers, Mongolian letters, and FIX-067's characters written as escapes pass.
var status = '✅ done, 🚀 sent, ⚠ check';
var korean = '안녕하세요';
var jamo = '가';
var mongolian = 'ᠮᠣᠩᠭᠣᠯ';
var escaped = ['\u061C', '\u00AD', '\u3164', '\uFFA0', '\u115F\u1160', '\u180E', '\u034F'];
var selectors = ['\u26A0\uFE0F', '\u180B', '\uDB40\uDD00'];
return [status, korean, jamo, mongolian, escaped.length, selectors.length];
