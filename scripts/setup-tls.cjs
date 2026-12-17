'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {execFileSync} = require('node:child_process');
const dir = process.env.AETHER_PROFILE || path.join(os.homedir(),'.aether-mirror');
fs.mkdirSync(dir,{recursive:true,mode:0o700});
const key = path.join(dir,'localhost-key.pem');
const cert = path.join(dir,'localhost.pem');
if (fs.existsSync(key) || fs.existsSync(cert)) throw Error('Certificate files already exist. Back them up before renewal.');
process.umask(0o077);
try {
  try {
    execFileSync('mkcert',['-key-file',key,'-cert-file',cert,'localhost','127.0.0.1'],{stdio:'inherit'});
  } catch {
    // Keep first-run usable on machines without mkcert. This certificate still
    // encrypts the loopback channel; browsers may require one-time trust.
    execFileSync('openssl',[
      'req','-x509','-newkey','rsa:3072','-sha256','-nodes','-days','825',
      '-keyout',key,'-out',cert,'-subj','/CN=localhost',
      '-addext','subjectAltName=DNS:localhost,IP:127.0.0.1'
    ],{stdio:'inherit'});
    console.warn('mkcert was not found; generated a loopback certificate. Trust localhost.pem in your browser once.');
  }
  fs.chmodSync(key,0o600);
} catch {
  console.error('Could not create the Secure Mode certificate. Install mkcert or OpenSSL, then run npm run setup:tls.');
  process.exitCode = 1;
}
