// target: es5 global
// expect-none
var sealed = new GlideEncrypter().encrypt('kgfix');
var op = new sn_kmf_ns.KMFCryptoOperation('x_acme.key', 'SYMMETRIC_ENCRYPTION');
var signer = new GlideCertificateEncryption();
var c = new GlideRecord('x_acme_vault');
c.get('kgfix1');
gs.info(c.u_token.nil());
