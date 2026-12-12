// target: es5 global
var n = 0;
// expect: PERF-LONG-LOOP@+1
for (var i = 0; i < 1000000; i++) n += i;
// expect: PERF-LONG-LOOP@+1
while (true) {
  n++;
  for (var j = 0; j < 3; j++) {
    if (j === n) break;
  }
}
