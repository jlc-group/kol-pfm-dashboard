const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

// Platform ต่อกลุ่มของลิงก์เอเจนซี่ (30 พ.ย. 2026) — ฝั่งที่เก็บ PostgreSQL (store/pg/projects.js + _snapshot.linkOut)
// ใช้ฐานข้อมูลจำลองในหน่วยความจำ (แทน pool.query / pool.connect) ไม่ต่อฐานจริง
// สำคัญ: โค้ดขึ้นก่อนรัน setup-db ได้ — ฐานที่ยังไม่มีคอลัมน์ group_platforms ต้องสร้าง/แก้ลิงก์แบบเดิมได้
// และตั้ง Platform ต่อกลุ่มแล้วต้องได้ error ชัด ๆ (route ตอบ 409) ไม่ใช่ทิ้งค่าเงียบ ๆ
process.env.NODE_ENV = 'test';
const SRC = path.join(__dirname, '../server/src');
const { pool } = require(path.join(SRC, 'config/db'));

const G = [
    { key: 'g1', platforms: ['TikTok'], products: ['L3'] },
    { key: 'g2', platforms: ['TikTok', 'Facebook'], products: ['L3', 'L8A'] },
    { key: 'g5', platforms: ['Facebook', 'TikTok'], products: ['L23'] }
];
const JSON_COLS = ['groups', 'products', 'platforms', 'group_platforms'];
let hasColumn = true;      // ฐานรัน setup-db แล้วหรือยัง
let links = [];            // แถว agency_links
let seq = 0;
let sqlLog = [];

function run(text, params = []) {
    const sql = String(text).replace(/\s+/g, ' ').trim();
    sqlLog.push(sql);
    if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(sql)) return { rows: [] };
    if (sql === 'SELECT id FROM projects WHERE id = $1') return { rows: params[0] === 80 ? [{ id: 80 }] : [] };
    if (sql.startsWith('SELECT COUNT(*)::int AS c FROM agency_links')) return { rows: [{ c: links.length }] };
    let m = sql.match(/^INSERT INTO agency_links \((.+)\) VALUES/);
    if (m) {
        const cols = m[1].split(',').map(s => s.trim());
        if (!hasColumn && cols.includes('group_platforms')) throw Object.assign(new Error('column "group_platforms" does not exist'), { code: '42703' });
        const row = { id: ++seq, team_read_at: null, agency_read_at: null, updated_at: null };
        if (hasColumn) row.group_platforms = {};
        cols.forEach((c, i) => { row[c] = JSON_COLS.includes(c) && typeof params[i] === 'string' ? JSON.parse(params[i]) : params[i]; });
        links.push(row);
        return { rows: [{ ...row }] };
    }
    m = sql.match(/^UPDATE agency_links SET (.+) WHERE id = \$(\d+) RETURNING \*$/);
    if (m) {
        const cols = m[1].split(',').map(s => s.trim().split(' = ')[0]);
        if (!hasColumn && cols.includes('group_platforms')) throw Object.assign(new Error('column "group_platforms" does not exist'), { code: '42703' });
        const row = links.find(l => l.id === params[Number(m[2]) - 1]);
        if (!row) return { rows: [] };
        cols.forEach((c, i) => { row[c] = JSON_COLS.includes(c) && typeof params[i] === 'string' ? JSON.parse(params[i]) : params[i]; });
        return { rows: [{ ...row }] };
    }
    if (sql.startsWith('SELECT * FROM agency_links WHERE project_id = $1 AND token = $2')) {
        return { rows: links.filter(l => l.project_id === params[0] && l.token === params[1]).map(l => ({ ...l })) };
    }
    if (sql.startsWith('SELECT * FROM agency_links WHERE project_id = ANY')) {
        return { rows: links.filter(l => params[0].includes(l.project_id)).map(l => structuredClone(l)) };
    }
    if (sql.startsWith('SELECT * FROM agency_messages') || sql.startsWith('SELECT * FROM agency_reports')) return { rows: [] };
    if (sql === 'SELECT project_id FROM agency_links WHERE token = $1') {
        return { rows: links.filter(l => l.token === params[0]).map(l => ({ project_id: l.project_id })) };
    }
    if (sql === 'SELECT * FROM projects WHERE id = $1') {
        return { rows: params[0] === 80 ? [{ id: 80, name: 'แคมเปญ', brand: 'Beauterry', ad_groups: structuredClone(G) }] : [] };
    }
    if (sql === 'SELECT * FROM projects WHERE share_token = $1') return { rows: [] };
    throw new Error('SQL ที่เทสต์ไม่รู้จัก: ' + sql);
}
pool.query = async (text, params) => run(text, params);
pool.connect = async () => ({ query: async (text, params) => run(text, params), release() {} });

const { projects } = require(path.join(SRC, 'store/pg/projects'));
const { linkOut } = require(path.join(SRC, 'store/pg/_snapshot'));

beforeEach(() => { hasColumn = true; links = []; seq = 0; sqlLog = []; });
after(async () => { try { await pool.end(); } catch { /* pool จำลอง */ } });

test('addAgencyLink: ตั้ง Platform ต่อกลุ่ม = เขียนคอลัมน์หลัง insert · เก็บเฉพาะกลุ่มที่ลิงก์เลือก · ไม่ตั้ง = ไม่แตะคอลัมน์', async () => {
    const l = await projects.addAgencyLink(80, 'A', 'tokA', { groups: ['g1', 'g2'], platforms: ['TikTok'], group_platforms: { g2: ['TikTok', 'Facebook'], g5: ['Facebook'] } });
    assert.deepEqual(l.group_platforms, { g2: ['TikTok', 'Facebook'] });
    assert.deepEqual(links[0].group_platforms, { g2: ['TikTok', 'Facebook'] });
    assert.ok(!sqlLog.some(s => s.startsWith('INSERT') && s.includes('group_platforms')), 'INSERT ใช้คอลัมน์เดิมเท่านั้น');
    sqlLog = [];
    const l2 = await projects.addAgencyLink(80, 'B', 'tokB', { groups: ['g1'], platforms: ['TikTok'] });
    assert.equal('group_platforms' in l2, false);
    assert.ok(!sqlLog.some(s => s.startsWith('UPDATE')), 'ไม่ได้ตั้ง = ไม่มี UPDATE');
});

test('addAgencyLink: ฐานยังไม่มีคอลัมน์ — ไม่ตั้ง = สร้างได้ปกติ · ตั้งไว้ = error GROUP_PLATFORMS_COLUMN_MISSING และไม่เหลือลิงก์ค้าง (rollback)', async () => {
    hasColumn = false;
    const ok = await projects.addAgencyLink(80, 'A', 'tokA', { groups: ['g1'], platforms: ['TikTok'], group_platforms: {} });
    assert.equal(ok.token, 'tokA');
    await assert.rejects(projects.addAgencyLink(80, 'B', 'tokB', { groups: ['g2'], group_platforms: { g2: ['Facebook'] } }),
        e => e.code === 'GROUP_PLATFORMS_COLUMN_MISSING');
    assert.ok(sqlLog.includes('ROLLBACK'), 'ล้มใน transaction = rollback (ฐานจริงไม่เหลือแถว tokB)');
});

test('updateAgencyLink: ส่งมา = แทนทั้งชุด · {} = ล้าง · เปลี่ยนกลุ่มโดยไม่ส่ง = ตัดกลุ่มที่ไม่ได้เลือกออก · ไม่ส่งอะไร = ไม่แตะ', async () => {
    await projects.addAgencyLink(80, 'A', 'tokA', { groups: ['g1', 'g2', 'g5'], platforms: ['TikTok'], group_platforms: { g2: ['TikTok', 'Facebook'], g5: ['Facebook'] } });
    let l = await projects.updateAgencyLink(80, 'tokA', { groups: ['g1', 'g2'] });
    assert.deepEqual(l.group_platforms, { g2: ['TikTok', 'Facebook'] }, 'g5 ไม่ได้เลือกแล้ว — ตัดออก');
    l = await projects.updateAgencyLink(80, 'tokA', { kol_count: 9 });
    assert.deepEqual(l.group_platforms, { g2: ['TikTok', 'Facebook'] });
    assert.equal(l.kol_count, 9);
    l = await projects.updateAgencyLink(80, 'tokA', { group_platforms: { g1: ['TikTok'], gx: ['X'] } });
    assert.deepEqual(l.group_platforms, { g1: ['TikTok'] });
    l = await projects.updateAgencyLink(80, 'tokA', { group_platforms: {} });
    assert.equal('group_platforms' in l, false, 'ล้างแล้ว linkOut ไม่ใส่คีย์ (หน้าตาเหมือนลิงก์เดิม)');
    assert.deepEqual(links[0].group_platforms, {});
});

test('updateAgencyLink: ฐานยังไม่มีคอลัมน์ — แก้ช่องอื่น / ส่ง {} ได้ปกติ · ตั้งค่าจริง = error (ไม่ทิ้งเงียบ)', async () => {
    hasColumn = false;
    await projects.addAgencyLink(80, 'A', 'tokA', { groups: ['g1', 'g2'], platforms: ['TikTok'] });
    let l = await projects.updateAgencyLink(80, 'tokA', { groups: ['g2'], kol_count: 3, group_platforms: {} });
    assert.equal(l.kol_count, 3);
    assert.deepEqual(l.groups, ['g2']);
    await assert.rejects(projects.updateAgencyLink(80, 'tokA', { group_platforms: { g2: ['Facebook'] } }),
        e => e.code === 'GROUP_PLATFORMS_COLUMN_MISSING');
});

test('resolveToken: คืน group_platforms ที่คิดแล้วทุกกลุ่มที่เลือก + platforms = ชุดรวม · ลิงก์ที่ไม่ตั้ง = เหมือนเดิม', async () => {
    await projects.addAgencyLink(80, 'A', 'tokA', { groups: ['g1', 'g2', 'g5'], platforms: ['TikTok'], group_platforms: { g2: ['Facebook', 'TikTok'] } });
    let r = await projects.resolveToken('tokA');
    assert.deepEqual(r.link.group_platforms, { g1: ['TikTok'], g2: ['TikTok', 'Facebook'], g5: ['TikTok'] });
    assert.deepEqual(r.link.platforms, ['TikTok', 'Facebook']);
    assert.equal(r.link.scoped, true);
    await projects.addAgencyLink(80, 'B', 'tokB', { groups: ['g5'], platforms: [] });
    r = await projects.resolveToken('tokB');
    assert.deepEqual(r.link.group_platforms, { g5: ['Facebook', 'TikTok'] });
    assert.deepEqual(r.link.platforms, ['Facebook', 'TikTok'], 'ไม่ได้ตั้งค่ากลาง = ทุก Platform ของกลุ่ม (เหมือนเดิม)');
});

test('linkOut: ใส่ group_platforms เฉพาะเมื่อมีค่า · แถวจากฐานที่ไม่มีคอลัมน์ / ค่าผิดรูป = ไม่มีคีย์', () => {
    const base = { token: 't', name: 'A', groups: ['g2'], products: [], platforms: ['TikTok'], kol_count: 0, created_at: 'x' };
    assert.deepEqual(linkOut({ ...base, group_platforms: { g2: ['Facebook'] } }, [], []).group_platforms, { g2: ['Facebook'] });
    for (const gp of [undefined, null, {}, [], 'x']) assert.equal('group_platforms' in linkOut({ ...base, group_platforms: gp }, [], []), false, String(gp));
});
