// Additive migration for JLC SSO login (8 ธ.ค. 2026). Default is a read-only preview.
// Adds users.sso_id / sso_email / sso_linked_at + partial unique index, and lets password_hash be NULL
// for accounts created through SSO. Existing rows, passwords and roles are not changed.
const { pool } = require('../server/src/config/db');
(async () => {
    const meta = (await pool.query('SELECT current_database() AS database')).rows[0];
    const cols = (await pool.query("SELECT column_name, is_nullable FROM information_schema.columns WHERE table_schema='public' AND table_name='users' AND column_name IN ('sso_id','sso_email','sso_linked_at','password_hash')")).rows;
    const has = name => cols.some(c => c.column_name === name);
    const pw = cols.find(c => c.column_name === 'password_hash');
    const roles = (await pool.query("SELECT role, COUNT(*)::int AS n FROM users GROUP BY role ORDER BY role")).rows;
    console.log(JSON.stringify({
        database: meta.database,
        ssoColumns: ['sso_id', 'sso_email', 'sso_linked_at'].filter(has),
        passwordHashNullable: pw ? pw.is_nullable === 'YES' : null,
        usersByRole: roles,
        apply: process.argv.includes('--apply')
    }));
    if (process.argv.includes('--apply')) {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            await client.query("SET LOCAL lock_timeout = '5s'");
            await client.query('ALTER TABLE public.users ADD COLUMN IF NOT EXISTS sso_id VARCHAR(64)');
            await client.query('ALTER TABLE public.users ADD COLUMN IF NOT EXISTS sso_email VARCHAR(255)');
            await client.query('ALTER TABLE public.users ADD COLUMN IF NOT EXISTS sso_linked_at TIMESTAMPTZ');
            await client.query('CREATE UNIQUE INDEX IF NOT EXISTS uq_users_sso_id ON public.users(sso_id) WHERE sso_id IS NOT NULL');
            await client.query('ALTER TABLE public.users ALTER COLUMN password_hash DROP NOT NULL');
            await client.query('COMMIT');
        } catch (e) { await client.query('ROLLBACK'); throw e; }
        finally { client.release(); }
        console.log('JLC SSO columns ready; existing users, passwords and roles unchanged.');
    }
})().catch(e => { console.error(e.code || e.name); process.exitCode = 1; }).finally(() => pool.end());
