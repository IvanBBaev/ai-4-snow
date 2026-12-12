// target: es5 global
// expect-none
var n = 0;
for (var i = 0; i < 1000; i++) n += i;
while (true) {
  if (++n > 10) break;
}
outer: for (;;) {
  for (var j = 0; j < 3; j++) {
    if (j === n) break outer;
  }
}
do {
  n--;
  if (n < 0) throw new Error('negative');
} while (true);
