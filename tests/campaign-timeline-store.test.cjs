const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

// ไทม์ไลน์ล็อก (30 พ.ย. 2026) — ที่เก็บ PostgreSQL: create เขียน timeline / product_check หลัง insert ในทรานแซกชันเดียว
// updateTimeline ล็อกแถว (FOR UPDATE) แล้วให้กติกาตัดสินจากค่าล่าสุด · ฐานที่ยังไม่ setup-db (ไม่มีคอลัมน์) ต้องสร้างแคมเปญแบบเดิมได้
// ฐานข้อมูลจำลองในหน่วยความจำ (แทน pool.query / pool.connect) ไม่ต่อฐานจริง
process.env.NODE_ENV = 'test';
const SRC = path.join(__dirname, '../server/src');
const { pool } = require(path.join(SRC, 'config/db'));

const JSON_COLS = ['products', 'ad_groups', 'hire_items', 'product_briefs', 'platform_briefs', 'platform_budgets', 'brief_file', 'timeline', 'product_check'];
let hasColumns = true, rows = [], seq = 0, log = [];
function run(text, params = []) {
    const sql = String(text).replace(/\s+/g, ' ').trim();
    log.push(sql);
    if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(sql)) return { rows: [] };
    let m = sql.match(/^INSERT INTO projects \((.+)\) VALUES/);
    if (m) {
        const cols = m[1].split(',').map(x => x.trim());
        const row = { id: ++seq };
        if (hasColumns) { row.timeline = null; row.product_check = null; }
        cols.forEach((c, i) => { row[c] = JSON_COLS.includes(c) && typeof params[i] === 'string' ? JSON.parse(params[i]) : params[i]; });
        rows.push(row);
        return { rows: [{ ...row }] };
    }
    m = sql.match(/^UPDATE projects SET (.+) WHERE id = \$(\d+) RETURNING \*$/);
    if (m) {
        const cols = m[1].split(',').map(x => x.trim().split(' = ')[0]);
        if (!hasColumns && cols.some(c => c === 'timeline' || c === 'product_check')) throw Object.assign(new Error('column does not exist'), { code: '42703' });
        const row = rows.find(r => r.id === params[Number(m[2]) - 1]);
        cols.forEach((c, i) => { row[c] = JSON_COLS.includes(c) && typeof params[i] === 'string' ? JSON.parse(params[i]) : params[i]; });
        return { rows: [{ ...row }] };
    }
    m = sql.match(/^SELECT \* FROM projects WHERE id = \$1 FOR UPDATE$/);
    if (m) return { rows: rows.filter(r => r.id === params[0]).map(r => structuredClone(r)) };
    throw new Error('SQL ที่เทสต์ไม่รู้จัก: ' + sql);
}
pool.query = async (text, params) => run(text, params);
pool.connect = async () => ({ query: async (text, params) => run(text, params), release() {} });
const { projects } = require(path.join(SRC, 'store/pg/projects'));
const T = require(path.join(SRC, 'store/campaignTimeline'));

beforeEach(() => { hasColumns = true; rows = []; seq = 0; log = []; });
after(async () => { try { await pool.end(); } catch { /* pool จำลอง */ } });

const FIELDS = { team_id: 1, created_by: 7, name: 'แคมเปญ', brand: 'Beauterry', creator: 'แพรว', start_date: '2026-12-21', end_date: '2027-01-19',
    ad_groups: [{ key: 'g1', products: ['L23'] }] };
const TL = { v: 1, locked_at: 'X', created_day: '2026-11-30', anchor_date: '2026-11-30', lead_days: 21, original: { start: '2026-12-21', end: '2027-01-19' }, changes: [] };
const PC = { items: { L23: { status: 'ready', eta: null, note: null, by_name: 'แพรว', at: 'X' } }, log: [] };

test('create: มี timeline = insert + เขียน timeline / product_check ในทรานแซกชันเดียว · ไม่มี = insert อย่างเดียวเหมือนเดิม', async () => {
    const r = await projects.create({ ...FIELDS, timeline: TL, product_check: PC });
    assert.deepEqual(r.timeline, TL);
    assert.deepEqual(r.product_check, PC);
    assert.deepEqual(log.filter(s => /^(BEGIN|COMMIT)$/.test(s)), ['BEGIN', 'COMMIT']);
    assert.ok(!log.some(s => s.startsWith('INSERT') && s.includes('timeline')), 'INSERT ใช้คอลัมน์เดิมเท่านั้น');
    log = [];
    const r2 = await projects.create(FIELDS);
    assert.equal(r2.timeline, null);
    assert.ok(!log.some(s => s.startsWith('UPDATE') || s === 'BEGIN'), 'ไม่มีไทม์ไลน์ = เหมือนเดิมทุกอย่าง');
});

test('create: ฐานยังไม่ setup-db (ไม่มีคอลัมน์) = สร้างแคมเปญได้ตามเดิม (ไม่ล็อก) ไม่ error', async () => {
    hasColumns = false;
    const r = await projects.create({ ...FIELDS, timeline: TL, product_check: PC });
    assert.equal(r.name, 'แคมเปญ');
    assert.equal('timeline' in r, false);
    assert.ok(!log.some(s => s.startsWith('UPDATE')));
});

test('updateTimeline: ล็อกแถวแล้วให้กติกาตัดสิน · เขียนวันที่ + timeline · error ไม่เขียน · ไม่เจอ = null · ไม่มีคอลัมน์ = 409', async () => {
    const p = await projects.create({ ...FIELDS, timeline: TL, product_check: PC, status: 'Active' });
    log = [];
    const body = { from: { start: '2026-12-21', end: '2027-01-19' }, to: { start: '2027-01-02', end: '2027-01-31' }, anchor_date: '2026-12-12',
        reason_type: 'product', reason: 'JNP2 ล็อตใหม่เข้า', by_name: 'แพรว' };
    const out = await projects.updateTimeline(p.id, row => T.applyTimelineChange(row, body, { today: '2026-12-05', isAdmin: false, hasPosted: false, at: 'Y' }));
    assert.equal(out.error, undefined);
    assert.deepEqual([out.row.start_date, out.row.end_date, out.row.timeline.changes.length], ['2027-01-02', '2027-01-31', 1]);
    assert.ok(log.includes('SELECT * FROM projects WHERE id = $1 FOR UPDATE'));
    // ส่งค่าเดิมซ้ำ = ค่าในฐานเปลี่ยนไปแล้ว → STALE ไม่เขียน
    log = [];
    const stale = await projects.updateTimeline(p.id, row => T.applyTimelineChange(row, body, { today: '2026-12-05', isAdmin: false, hasPosted: false, at: 'Z' }));
    assert.equal(stale.error.key, 'TIMELINE_STALE');
    assert.ok(!log.some(s => s.startsWith('UPDATE')));
    assert.equal(await projects.updateTimeline(999, () => ({ data: {} })), null);
    assert.equal(await projects.updateTimeline('abc', () => ({ data: {} })), null);
    hasColumns = false; rows = []; seq = 0;
    const legacy = await projects.create(FIELDS);
    const nr = await projects.updateTimeline(legacy.id, () => ({ data: { timeline: TL } }));
    assert.deepEqual([nr.error.code, nr.error.key], [409, 'TIMELINE_NOT_READY']);
});
