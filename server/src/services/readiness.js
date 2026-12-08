const fs = require('node:fs');
const path = require('node:path');
const { pool } = require('../config/db');
const schema = fs.readFileSync(path.join(__dirname, '../models/schema.sql'), 'utf8');
// ตารางของฟีเจอร์เสริมที่ขาดได้โดยเว็บยังทำงาน — ไม่นับในด่านความพร้อม
// talents (Talent Book เพิ่มคนเอง 29 ก.ย. 2026): ถ้าโค้ดขึ้นก่อนรัน setup-db ทั้งเว็บต้องไม่ล่ม
// (แท็บ Talent Book ยังเปิดได้ — _snapshot กัน 42P01 · เส้นเพิ่มคนจะ error จนกว่าจะสร้างตาราง)
// talent_jobs (งานที่จ้างของคนใน Talent Book 1 ต.ค. 2026): กติกาเดียวกัน — อ่านได้ว่าง เส้นเพิ่มงานจะ error จนกว่าจะรัน setup-db
// catalog_products / catalog_targets (หน้า Products & Targets 7 ต.ค. 2026): ไม่มีตาราง = ใช้รายการสินค้า/Target ตั้งต้นในโค้ด
// (เส้นอ่านคืนค่าว่าง · เส้นบันทึกตอบ 503 บอกให้รัน setup-db)
// system_tokens (หน้า Token ระบบ 11 พ.ย. 2026): ไม่มีตาราง = หน้า admin บอกให้รัน setup-db · ประตู /api/integrations/ad-rights ตอบ 503
const OPTIONAL_TABLES = new Set(['talents', 'talent_jobs', 'catalog_products', 'catalog_targets', 'system_tokens']);
const tables = [...schema.matchAll(/CREATE TABLE IF NOT EXISTS\s+(\w+)/g)].map(match => match[1])
    .filter(name => !OPTIONAL_TABLES.has(name));

async function checkDatabase() {
    // A connection alone is insufficient: a fresh empty DB must fail readiness.
    const result = await pool.query({
        text: 'SELECT name FROM unnest($1::text[]) AS name WHERE to_regclass(name) IS NULL',
        values: [tables], query_timeout: 5000
    });
    if (result.rows.length) throw new Error('Database schema is not ready');
    const columns = await pool.query({
        text: "SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='submissions' AND column_name='perf_sources'",
        query_timeout: 5000
    });
    if (!columns.rows.length) throw new Error('Performance source migration is required');
    // JLC SSO (8 ธ.ค. 2026) — ด่าน deploy (check:production) ไม่ผ่านจนกว่าจะรัน scripts/migrate-sso.cjs --apply
    // เวอร์ชันเดิมยังรันต่อ ไม่ล่ม (we-platform หยุดก่อน restart)
    const sso = await pool.query({
        text: "SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='users' AND column_name='sso_id'",
        query_timeout: 5000
    });
    if (!sso.rows.length) throw new Error('JLC SSO migration is required');
}

module.exports = { checkDatabase };
