'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

const dir = process.env.AETHER_PROFILE || path.join(os.homedir(), '.aether-mirror');
const signer = process.env.AETHER_SIGNING_KEY || path.join(dir,'signing.pem');
const trusted = process.env.AETHER_VERIFY_KEY || path.join(dir,'trusted.pem');

function inventory(root) {
  const files = {};
  function visit(name) {
    const file = path.join(root,name);
    const stat = fs.lstatSync(file);
    if (stat.isDirectory()) {
      for (const child of fs.readdirSync(file).sort()) visit(name + '/' + child);
    } else {
      if (!stat.isFile()) throw Error('Unexpected file type in signed build');
      files[name] = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    }
  }
  for (const name of ['dist/index.js','dist/server.jsc','dist/release.cjs','.next/server','.next/static',
    '.next/BUILD_ID','next.config.mjs','package.json','package-lock.json','bin/scrcpy-server.jar','public',
    'node_modules/tesseract.js/dist/worker.min.js','node_modules/tesseract.js-core',
    'node_modules/@tesseract.js-data/eng/4.0.0_best_int']) visit(name);
  for (const file of ['bin/adb','bin/adb.exe']) {
    if (fs.existsSync(path.join(root,file))) visit(file);
  }
  return Buffer.from(JSON.stringify(files));
}

function signBuild(root) {
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  if (!process.env.AETHER_SIGNING_KEY && !process.env.AETHER_VERIFY_KEY &&
      !fs.existsSync(signer) && !fs.existsSync(trusted)) {
    const keys = crypto.generateKeyPairSync('ed25519');
    fs.writeFileSync(signer,keys.privateKey.export({format:'pem',type:'pkcs8'}),{flag:'wx',mode:0o600});
    fs.writeFileSync(trusted,keys.publicKey.export({format:'pem',type:'spki'}),{flag:'wx',mode:0o600});
  }
  const signature = crypto.sign(null,inventory(root),fs.readFileSync(signer));
  fs.writeFileSync(path.join(root,'dist/release.sig'),signature);
  verifyBuild(root);
}

function verifyBuild(root) {
  const signature = fs.readFileSync(path.join(root,'dist/release.sig'));
  if (!crypto.verify(null,inventory(root),fs.readFileSync(trusted),signature))
    throw Error('Build verification failed. Rebuild from a trusted checkout.');
}

module.exports = { signBuild, verifyBuild };
