const { test } = require('node:test');
const assert = require('node:assert/strict');
const dbPath = require.resolve('../server/src/config/db');
let missing = false, ssoMissing = false, calls = [];
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { pool: {
    query: async q => {
        calls.push(q.text);
        if (q.text.includes("column_name='sso_id'")) return { rows: ssoMissing ? [] : [{}] };
        if (q.text.includes('information_schema.columns')) return { rows: missing ? [] : [{}] };
        return { rows: [] };
    }
} } };
const { checkDatabase } = require('../server/src/services/readiness');
test('readiness refuses deployment without the performance evidence migration', async () => {
    missing = true;
    await assert.rejects(checkDatabase(), /Performance source migration is required/);
    missing = false;
    await checkDatabase();
    // perf_sources (ไม่ผ่าน 1 + ผ่าน 1) + sso_id (ผ่าน 1) — ด่าน JLC SSO เพิ่ม 8 ธ.ค. 2026
    assert.equal(calls.filter(q => q.includes('information_schema.columns')).length, 3);
});
test('readiness refuses deployment without the JLC SSO migration (users.sso_id)', async () => {
    ssoMissing = true;
    await assert.rejects(checkDatabase(), /JLC SSO migration is required/);
    ssoMissing = false;
    await checkDatabase();
});
