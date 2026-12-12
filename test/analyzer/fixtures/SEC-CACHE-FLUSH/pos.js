// target: es5 global
// expect: SEC-CACHE-FLUSH@+1
gs.cacheFlush();
// expect: SEC-CACHE-FLUSH@+1
GlideCacheManager.flushTable('incident');
