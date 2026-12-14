// expect-none
// Right-to-left letters without any control character: שלום, مرحبا.
var hebrew = 'שלום עולם';
var arabic = "مرحبا بالعالم";
var mixed = 'Ticket 42: ' + arabic;
return [hebrew, mixed];
