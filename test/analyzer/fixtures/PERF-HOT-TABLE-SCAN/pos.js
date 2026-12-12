// target: es5 global
var ga = new GlideAggregate('sys_journal_field');
ga.addQuery('element', 'comments');
ga.addAggregate('COUNT');
// expect: PERF-HOT-TABLE-SCAN@+1
ga.query();
var att = new GlideRecord('sys_attachment');
att.addQuery('file_name', 'ENDSWITH', '.pdf');
att.orderByDesc('size_bytes');
att.setLimit(10);
// expect: PERF-HOT-TABLE-SCAN@+1
att.query();
return [ga.next() && ga.getAggregate('COUNT'), att.next()];
