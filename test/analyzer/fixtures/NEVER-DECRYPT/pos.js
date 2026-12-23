// target: es5 global
var c = new GlideRecord('x_acme_vault');
c.get('kgfix1');
// expect: NEVER-DECRYPT@+1
var secret = c.u_token.getDecryptedValue();
// expect: NEVER-DECRYPT@+1
var clear = new GlideEncrypter().decrypt('kgfix');
var E = GlideEncrypter;
// expect: NEVER-DECRYPT@+1
var again = new E().decrypt('kgfix');
// expect: NEVER-DECRYPT@+1
var open = new sn_kmf_ns.KMFCryptoOperation('x_acme.key', 'SYMMETRIC_DECRYPTION');
// expect: NEVER-DECRYPT@+1
var unread = new sn_kmf_ns.KMFCryptoOperation('x_acme.key', gs.getProperty('x_acme.operation'));
