const bcrypt = require("bcryptjs");
const { z } = require("zod");
const { Writable } = require("node:stream");
const { createInterface } = require("node:readline/promises");
const { pool, withTransaction } = require("../config/database");
const env = require("../config/environment");

const emailSchema = z.string().trim().email().max(255);

async function createAdmin(email, password) {
  const validated = emailSchema.safeParse(email);
  if (!validated.success) throw new Error("Provide a valid administrator email address.");
  const address = validated.data.toLowerCase();
  const database = new URL(env.DATABASE_URL);
  const localTest = env.NODE_ENV === "test" && database.hostname === "127.0.0.1" &&
    /^\/farm2fork_test_[a-z0-9_]+$/.test(database.pathname);
  const min = localTest ? 8 : 12;
  if (typeof password !== "string" || password.trim().length < min || Buffer.byteLength(password) > 72) {
    throw new Error(`Use a private password of at least ${min} characters and up to 72 bytes.`);
  }

  const hash = await bcrypt.hash(password, 12);
  return withTransaction(async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [address]);
    const existing = await client.query("SELECT id FROM public.users WHERE lower(email) = $1", [address]);
    if (existing.rowCount) throw new Error("This email is already registered. The existing account was preserved.");
    const { rows } = await client.query(
      `INSERT INTO public.users (first_name, last_name, email, password_hash, role)
       VALUES ('Farm2Fork', 'Administrator', $1, $2, 'ADMIN')
       ON CONFLICT DO NOTHING RETURNING email`,
      [address, hash]
    );
    if (!rows[0]) throw new Error("This email is already registered. The existing account was preserved.");
    return rows[0].email;
  });
}

async function promptPassword() {
  if (!process.stdin.isTTY) throw new Error("Run this command in an interactive terminal.");
  const muted = new Writable({ write(_chunk, _encoding, done) { done(); } });
  const terminal = createInterface({ input: process.stdin, output: muted, terminal: true });
  try {
    process.stdout.write("Administrator password (input is hidden): ");
    return await terminal.question("");
  } finally {
    terminal.close();
    process.stdout.write("\n");
  }
}

if (require.main === module) {
  const email = process.argv[2];
  (async () => {
    if (!emailSchema.safeParse(email).success) throw new Error("Usage: npm run admin:create -- <email>");
    console.log("Created administrator " + await createAdmin(email, await promptPassword()));
  })().catch(error => {
    console.error(error.code ? "The administrator could not be created. Check the configured database." : error.message);
    process.exitCode = 1;
  }).finally(() => pool.end());
}

module.exports = { createAdmin };
