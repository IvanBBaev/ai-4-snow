// target: es5 global
// FIX-324: a value that holds the text of a grouping or an order is no term of the query: the aggregate stays one group's.
var out = {};
var group = new GlideAggregate('incident');
group.addEncodedQuery('active=true^short_descriptionLIKEGROUPBYstate');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
group.addAggregate('MAX', 'opened_at');
group.query();
out.group = group.next() ? group.getAggregate('MAX', 'opened_at') : null;
var order = new GlideAggregate('incident');
order.addEncodedQuery('short_description=ORDERBYDESCopened_at');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
order.addAggregate('MAX', 'opened_at');
order.query();
out.order = order.next() ? order.getAggregate('MAX', 'opened_at') : null;
var word = new GlideAggregate('incident');
word.addEncodedQuery('short_descriptionLIKEsee ORDERBY and GROUPBY^active=true');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
word.addAggregate('SUM', 'reassignment_count');
word.query();
out.word = word.next() ? word.getAggregate('SUM', 'reassignment_count') : null;
// An escaped caret, a list, a text search, an alternative and a new query hold a value too.
var escaped = new GlideAggregate('incident');
escaped.addEncodedQuery('short_description=a^^GROUPBYstate');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
escaped.addAggregate('MIN', 'opened_at');
escaped.query();
out.escaped = escaped.next() ? escaped.getAggregate('MIN', 'opened_at') : null;
var listed = new GlideAggregate('incident');
listed.addEncodedQuery('categoryINhardware,GROUPBYstate,ORDERBYstate');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
listed.addAggregate('AVG', 'reassignment_count');
listed.query();
out.listed = listed.next() ? listed.getAggregate('AVG', 'reassignment_count') : null;
var search = new GlideAggregate('incident');
search.addEncodedQuery('123TEXTQUERY321=GROUPBYstate');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
search.addAggregate('MAX', 'opened_at');
search.query();
out.search = search.next() ? search.getAggregate('MAX', 'opened_at') : null;
var either = new GlideAggregate('incident');
either.addEncodedQuery('active=true^ORshort_description=GROUPBYstate^NQcategory=ORDERBYstate');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
either.addAggregate('MAX', 'opened_at');
either.query();
out.either = either.next() ? either.getAggregate('MAX', 'opened_at') : null;
// What a related query holds is no term of this one, and a value beside a script's is a value.
var related = new GlideAggregate('incident');
related.addEncodedQuery('RLQUERYtask_sla.task,>=1^GROUPBYstage^ENDRLQUERY^active=true');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
related.addAggregate('MAX', 'opened_at');
related.query();
out.related = related.next() ? related.getAggregate('MAX', 'opened_at') : null;
var scripted = new GlideAggregate('incident');
scripted.addEncodedQuery('opened_at>javascript:gs.daysAgoStart(7)^short_descriptionLIKEGROUPBY');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
scripted.addAggregate('MAX', 'opened_at');
scripted.query();
out.scripted = scripted.next() ? scripted.getAggregate('MAX', 'opened_at') : null;
// A name that no field has is no term: neither a group nor an order.
var label = new GlideAggregate('incident');
label.addEncodedQuery('active=true^GROUPBYCategory');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
label.addAggregate('MAX', 'opened_at');
label.query();
out.label = label.next() ? label.getAggregate('MAX', 'opened_at') : null;
var labelled = new GlideAggregate('incident');
labelled.addEncodedQuery('active=true^ORDERBYDESCOpened at');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
labelled.addAggregate('MAX', 'opened_at');
labelled.query();
out.labelled = labelled.next() ? labelled.getAggregate('MAX', 'opened_at') : null;
// Put together from parts, in a variable, or in one of several queries.
var text = 'GROUP' + 'BYstate';
var parts = new GlideAggregate('incident');
parts.addEncodedQuery('active=true^short_descriptionLIKE' + text);
// expect: CORR-AGG-IMPLICIT-GROUP@+1
parts.addAggregate('MAX', 'opened_at');
parts.query();
out.parts = parts.next() ? parts.getAggregate('MAX', 'opened_at') : null;
var several = new GlideAggregate('incident');
several.addEncodedQuery('active=true');
several.addEncodedQuery('short_description=GROUPBYstate');
several.addEncodedQuery('category=ORDERBYstate');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
several.addAggregate('MAX', 'opened_at');
several.query();
out.several = several.next() ? several.getAggregate('MAX', 'opened_at') : null;
// Beside a real order the order alone is judged: another field's, a MIN's, and a COUNT's orderBy().
var beside = new GlideAggregate('incident');
beside.addEncodedQuery('short_descriptionLIKEGROUPBYstate^ORDERBYDESCpriority');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
beside.addAggregate('MAX', 'opened_at');
beside.query();
out.beside = beside.next() ? beside.getAggregate('MAX', 'opened_at') : null;
var least = new GlideAggregate('incident');
least.addEncodedQuery('short_descriptionLIKEGROUPBYstate^ORDERBYopened_at');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
least.addAggregate('MIN', 'opened_at');
least.query();
out.least = least.next() ? least.getAggregate('MIN', 'opened_at') : null;
var counted = new GlideAggregate('incident');
counted.addEncodedQuery('short_descriptionLIKEGROUPBYstate');
counted.addAggregate('COUNT');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
counted.orderBy('state');
counted.query();
out.counted = counted.next() ? counted.getAggregate('COUNT') : null;
// As before the change: a query the analyzer cannot read, or whose text it knows in part, excuses nothing, and in one with a
// parser error an order that was read is judged.
var unread = new GlideAggregate('incident');
unread.addEncodedQuery(A4S.params.query);
// expect: CORR-AGG-IMPLICIT-GROUP@+1
unread.addAggregate('MAX', 'opened_at');
unread.query();
out.unread = unread.next() ? unread.getAggregate('MAX', 'opened_at') : null;
var partly = new GlideAggregate('incident');
partly.addEncodedQuery('short_descriptionLIKE' + A4S.params.text + '^GROUPBYstate');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
partly.addAggregate('MAX', 'opened_at');
partly.query();
out.partly = partly.next() ? partly.getAggregate('MAX', 'opened_at') : null;
var one = 'active=true^GROUPBYstate';
if (A4S.params.all) one = 'GROUPBYstate';
var eitherText = new GlideAggregate('incident');
eitherText.addEncodedQuery(one);
// expect: CORR-AGG-IMPLICIT-GROUP@+1
eitherText.addAggregate('MAX', 'opened_at');
eitherText.query();
out.eitherText = eitherText.next() ? eitherText.getAggregate('MAX', 'opened_at') : null;
var wrong = new GlideAggregate('incident');
wrong.addEncodedQuery('active==true^ORDERBYopened_at');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
wrong.addAggregate('MIN', 'opened_at');
wrong.query();
out.wrong = wrong.next() ? wrong.getAggregate('MIN', 'opened_at') : null;
var wrongPlain = new GlideAggregate('incident');
wrongPlain.addEncodedQuery('active==true');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
wrongPlain.addAggregate('MAX', 'opened_at');
wrongPlain.query();
out.wrongPlain = wrongPlain.next() ? wrongPlain.getAggregate('MAX', 'opened_at') : null;
return out;
