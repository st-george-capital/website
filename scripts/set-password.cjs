// Sets a user's password from the terminal (there is no "forgot password" flow on the site yet).
// The password is typed at a hidden prompt and never shown or logged. Needs the database connection
// in .env (DIRECT_URL) — this changes the PRODUCTION account.
//   node scripts/set-password.cjs you@example.com
require('@next/env').loadEnvConfig(process.cwd());
const bcrypt = require('bcryptjs');
const { Client } = require('pg');

function ask(question) {
  return new Promise((resolve) => {
    process.stdout.write(question);
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';
    const onData = (ch) => {
      if (ch === '\r' || ch === '\n') {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.removeListener('data', onData);
        process.stdout.write('\n');
        resolve(value);
      } else if (ch === '\u0003') {
        process.exit(1);
      } else if (ch === '\u007f') {
        value = value.slice(0, -1);
      } else {
        value += ch;
      }
    };
    stdin.on('data', onData);
  });
}

(async () => {
  const email = String(process.argv[2] || '').trim().toLowerCase();
  if (!email) throw new Error('Usage: node scripts/set-password.cjs you@example.com');
  const client = new Client({ connectionString: process.env.DIRECT_URL, connectionTimeoutMillis: 8000 });
  await client.connect();
  try {
    const { rows } = await client.query('select id from "User" where lower(email) = $1', [email]);
    if (rows.length !== 1) throw new Error(`No user with email ${email}.`);
    const pw = await ask('New password (hidden): ');
    if (pw.length < 10) throw new Error('Use at least 10 characters.');
    if ((await ask('Repeat it: ')) !== pw) throw new Error('The passwords did not match; nothing was changed.');
    await client.query('update "User" set "passwordHash" = $1, "updatedAt" = now() where id = $2', [await bcrypt.hash(pw, 10), rows[0].id]);
    console.log(`Password updated for ${email}.`);
  } finally {
    await client.end();
  }
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
