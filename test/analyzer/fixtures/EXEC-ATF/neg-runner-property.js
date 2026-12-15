// target: es5 global
// Setting the runner property stays WRITE-PROPERTY (tier X); it starts no test.
// expect: WRITE-PROPERTY@+1
gs.setProperty('sn_atf.runner.enabled', 'true');
