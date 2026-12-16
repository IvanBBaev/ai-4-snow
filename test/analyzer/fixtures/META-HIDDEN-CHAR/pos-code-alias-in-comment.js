// FIX-208, the lead's call of 23:58, 2026-12-16: in a comment of either kind, wherever it stands. The engine tests a
// comment's characters by their low 16 bits too: between a block comment's star and slash it drops U+1200B as U+200B,
// which ends the comment there, so the code the analyzer reads as the comment's text runs. Elsewhere in a comment it is
// refused as well, the CJK U+2200B and U+12000 (read as U+2000 EN QUAD) included: accepted false blocks.
// expect: META-HIDDEN-CHAR@+1
/* a note *𒀋/ var gr = new GlideRecord('sys_audit'); gr.query(); gr.deleteMultiple(); /* */
// expect: META-HIDDEN-CHAR@+1
// sent 𢀋
// expect: META-HIDDEN-CHAR@+1
/* a 𒀀 b */
return 1;
