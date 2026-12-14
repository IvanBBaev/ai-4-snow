// Trojan Source, commenting out: the if reads as part of the comment.
var isAdmin = false;
// expect: META-HIDDEN-CHAR@+1
/*‮ } ⁦if (isAdmin)⁩ ⁦ begin admins only */
gs.info('You are an admin.');
// expect: META-HIDDEN-CHAR@+1
/* end admins only ‮ { ⁦*/
return isAdmin;
