(function () { try { var __ai4snowResult = (function () {var gr = new GlideRecord('incident');
gr.setLimit(1);
gr.query();
return gr.next() ? gr.getValue('number') : null;
})(); if (typeof __ai4snowResult !== 'undefined') { gs.print('@@A4S:00112233445566778899aabbccddeeff:R@@' + JSON.stringify(__ai4snowResult)); } } catch (e) { gs.print('@@A4S:00112233445566778899aabbccddeeff:E@@' + JSON.stringify({ message: String((e && e.message) || e), line: e && e.lineNumber, stack: e && e.stack ? String(e.stack) : '' })); } })();
