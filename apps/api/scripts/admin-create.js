// Creates (or resets the password of) the one admin user.
//   npm run admin:create -- you@example.com 'a-long-password'
// Omit the password to be prompted (input is hidden).
import readline from 'node:readline';
import bcrypt from 'bcrypt';
import { loadConfig } from '@tracker/config';
import { createPool, users } from '@tracker/db';
import { BCRYPT_COST } from '../src/auth.js';

function promptHidden(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (s) => {
      if (s.includes(question)) rl.output.write(s);
    };
    rl.question(question, (answer) => {
      rl.output.write('\n');
      rl.close();
      resolve(answer);
    });
  });
}

const [email, passwordArg] = process.argv.slice(2);
if (!email || !email.includes('@')) {
  console.error('Usage: npm run admin:create -- <email> [password]');
  process.exit(1);
}
const password = passwordArg ?? (await promptHidden('Password (min 10 characters): '));
if (!password || password.length < 10) {
  console.error('Password must be at least 10 characters.');
  process.exit(1);
}

const cfg = loadConfig();
const pool = createPool(cfg.DATABASE_URL, { max: 1 });
try {
  const hash = await bcrypt.hash(password, BCRYPT_COST);
  const existing = await users.findByEmail(pool, email);
  if (existing && existing.role !== 'admin') {
    console.error(`${existing.email} is a ${existing.role} login; manage it under Users in the panel.`);
    process.exitCode = 1;
  } else if (existing) {
    await users.updatePassword(pool, existing.id, hash);
    console.log(`Password updated for ${existing.email}.`);
  } else {
    const u = await users.create(pool, { email, passwordHash: hash, role: 'admin' });
    console.log(`Admin created: ${u.email} (id ${u.id}).`);
  }
} finally {
  await pool.end();
}
