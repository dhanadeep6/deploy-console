// Deploy Console v2.4 - validates a certificate/key pair before the gateway uses it.
//   node cert-check.js <fullchain.pem> <private.key>
// Prints one JSON line: { ok, error, subject, issuer, validFrom, validTo, daysLeft, keyMatches, names, chainCerts }
// Exit code 0 = usable, 1 = not usable.
'use strict';
const fs = require('fs');
const crypto = require('crypto');

function out(o, code) { process.stdout.write(JSON.stringify(o)); process.exit(code); }
const [certFile, keyFile] = process.argv.slice(2);
if (!certFile || !keyFile) out({ ok: false, error: 'usage: cert-check.js <cert> <key>' }, 1);

let certPem, keyPem;
try { certPem = fs.readFileSync(certFile); } catch (e) { out({ ok: false, error: `cannot read certificate file: ${e.message}` }, 1); }
try { keyPem = fs.readFileSync(keyFile); } catch (e) { out({ ok: false, error: `cannot read key file: ${e.message}` }, 1); }

let cert;
try { cert = new crypto.X509Certificate(certPem); } catch (e) { out({ ok: false, error: `not a valid PEM certificate: ${e.message}` }, 1); }
let key;
try { key = crypto.createPrivateKey(keyPem); } catch (e) { out({ ok: false, error: `not a valid unencrypted PEM private key: ${e.message}` }, 1); }

const chainCerts = (certPem.toString().match(/-----BEGIN CERTIFICATE-----/g) || []).length;
const validTo = new Date(cert.validTo);
const daysLeft = Math.floor((validTo - new Date()) / 86400000);
const keyMatches = cert.checkPrivateKey(key);
const info = {
  ok: true, subject: cert.subject.replace(/\n/g, ', '), issuer: cert.issuer.replace(/\n/g, ', '),
  validFrom: cert.validFrom, validTo: cert.validTo, daysLeft, keyMatches, chainCerts,
  names: (cert.subjectAltName || '').replace(/DNS:/g, '').split(',').map((s) => s.trim()).filter(Boolean),
};
if (!keyMatches) { info.ok = false; info.error = 'the private key does not belong to this certificate'; }
else if (daysLeft < 0) { info.ok = false; info.error = `certificate expired on ${cert.validTo}`; }
out(info, info.ok ? 0 : 1);
