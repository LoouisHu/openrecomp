/**
 * Make the APP_PASSWORD_HASH value for a password (scrypt).
 *   npm run hash-password                       # asks for it (hidden)
 *   npm run hash-password -- --password 'secret'
 *   printf '%s' 'secret' | npm run hash-password
 */
import { hashPassword, verifyPassword } from '../src/auth.ts';

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin as AsyncIterable<Buffer>) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
}

/** Ask on the terminal without echoing what is typed. */
function prompt(question: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    process.stderr.write(question);
    let value = '';
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    const onData = (ch: string) => {
      for (const c of ch) {
        if (c === '\r' || c === '\n') {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off('data', onData);
          process.stderr.write('\n');
          return resolve(value);
        }
        if (c === '\u0003') {
          stdin.setRawMode(false);
          process.stderr.write('\n');
          return reject(new Error('cancelled'));
        }
        if (c === '\u007f' || c === '\b') value = value.slice(0, -1);
        else value += c;
      }
    };
    stdin.on('data', onData);
  });
}

async function main(): Promise<void> {
  const i = process.argv.indexOf('--password');
  let password: string;
  if (i >= 0) password = process.argv[i + 1] ?? '';
  else if (!process.stdin.isTTY) password = await readStdin();
  else {
    password = await prompt('Password: ');
    const again = await prompt('Again: ');
    if (again !== password) throw new Error('the passwords differ');
  }
  if (password.length < 10) throw new Error('use at least 10 characters');
  const hash = hashPassword(password);
  if (!verifyPassword(password, hash)) throw new Error('self-check failed');
  // Only the hash goes to stdout, so it can be piped; never the password.
  process.stdout.write(hash + '\n');
  process.stderr.write('Set this as APP_PASSWORD_HASH (in Coolify, or .env for local dev).\n');
}

main().catch((err: unknown) => {
  process.stderr.write(`hash-password: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
