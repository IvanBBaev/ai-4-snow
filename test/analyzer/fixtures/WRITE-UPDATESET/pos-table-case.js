// target: es5 global
// A table name in any letter case is the same table (FIX-096).
var s = new GlideRecord('SYS_UPDATE_SET');
s.name = 'x';
// expect: WRITE-UPDATESET@+1
s.insert();
// A data table that no update set captures counts only as it is spelled: it clears the write.
var i = new GlideRecord('INCIDENT');
i.get(id);
// expect: WRITE-UPDATESET@+1
i.update();
