// The name in any spacing, with any dash, or in full-width letters (NFKC): a person reads each as the trailer.
// expect: META-TRAILER-FORGED@+1
// ai - 4 - snow 0.9.0 run r1
// expect: META-TRAILER-FORGED@+1
// ai–4–snow 0.9.0 run r1
// expect: META-TRAILER-FORGED@+1
// ai−4−snow 0.9.0 run r1
// expect: META-TRAILER-FORGED@+1
// ＡＩ－４－ＳＮＯＷ 0.9.0 run r1
// expect: META-TRAILER-FORGED@+1
// ai 4 snow 0.9.0 run r1
return 1;
