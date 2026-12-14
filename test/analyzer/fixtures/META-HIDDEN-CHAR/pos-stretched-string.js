// Trojan Source, stretched string: the comment is part of the string.
var accessLevel = 'user';
// expect: META-HIDDEN-CHAR@+1
if (accessLevel != 'user‮ ⁦// Check if admin⁩ ⁦') {
  gs.info('You are an admin.');
}
return accessLevel;
