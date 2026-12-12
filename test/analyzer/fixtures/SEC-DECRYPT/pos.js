// target: es5 global
var cred = new GlideRecord('sys_auth_profile_basic');
cred.get(id);
// expect: SEC-DECRYPT@+1
var secret = cred.password.getDecryptedValue();
// expect: SEC-DECRYPT@+1
var clear = new GlideEncrypter().decrypt(value);
// expect: SEC-DECRYPT@+1
var signer = new GlideCertificateEncryption();
// expect: SEC-DECRYPT@+1
var key = new sn_kmf_ns.KMFCryptoOperation('x_acme.key', 'SYMMETRIC_DECRYPTION');
