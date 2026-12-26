#!/usr/bin/env node
// Generates an scrypt password hash compatible with api/_lib/auth.ts.
// Usage: npm run hash-password -- "YourStrongPassphrase"
// Or interactive prompt without echoing to shell history: npm run hash-password
import crypto from 'node:crypto';
import readline from 'node:readline';

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('base64url');
  const derived = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 }).toString('base64url');
  return `scrypt$${salt}$${derived}`;
}

function generateSecret() {
  return crypto.randomBytes(32).toString('base64url');
}

const argPassword = process.argv[2];
if (argPassword !== undefined) {
  if (argPassword.length < 10) {
    console.error('Error: Use a passphrase of at least 10 characters.');
    process.exit(1);
  }
  console.log('\nPassword hash (put inside APP_USERS_JSON):');
  console.log(hashPassword(argPassword));
  console.log('\nFresh SESSION_SECRET (if you need one):');
  console.log(generateSecret());
  console.log('');
  process.exit(0);
}

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
rl.question('Enter password to hash (min 10 chars): ', (pw) => {
  rl.close();
  if (!pw || pw.length < 10) {
    console.error('Error: Use a passphrase of at least 10 characters.');
    process.exit(1);
  }
  console.log('\nPassword hash (put inside APP_USERS_JSON):');
  console.log(hashPassword(pw));
  console.log('\nFresh SESSION_SECRET (if you need one):');
  console.log(generateSecret());
  console.log('');
});
