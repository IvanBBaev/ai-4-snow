const rows = [];
let gr = new GlideRecord('incident');
gr.setLimit(5);
gr.query();
while (gr.next()) rows.push(`${gr.number}`);
return rows;
