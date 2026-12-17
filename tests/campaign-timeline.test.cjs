const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { once } = require('node:events');
const { pathToFileURL } = require('node:url');

// ไทม์ไลน์ล็อก + สินค้าพร้อมส่ง ของแคมเปญ KOL (30 พ.ย. 2026)
// ผู้ใช้ตั้ง: นับจากวันสร้าง · วันลงคลิป (โพสต์จริง) ≥ วันเริ่มนับ + 21 วันปฏิทิน · ตอนสร้างบอกความพร้อมสินค้าทุกตัว (พร้อม / วันที่ของเข้า)
// เลื่อนต้องมีเหตุผล + ชื่อ (ตั้งต้นคนสร้าง · ชื่ออื่นติ๊กทำแทน) · KOL ได้ 21 วันใหม่นับจากวันเริ่มนับใหม่ · สร้างแล้วล็อก · admin ข้ามกติกาได้พร้อมเหตุผล
// ทั้งหมดใช้ข้อมูลจำลอง ไม่แตะฐานข้อมูลจริง
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = crypto.randomBytes(48).toString('hex');
process.env.UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'kol-timeline-'));
const SRC = path.join(__dirname, '../server/src');

const pg = require(require.resolve('pg', { paths: [SRC] }));
const noRealDb = () => { throw new Error('Unexpected real database connection in campaign-timeline test'); };
pg.Pool.prototype.connect = async function () { noRealDb(); };
pg.Client.prototype.connect = async function () { noRealDb(); };
const { pool } = require(path.join(SRC, 'config/db'));
pool.query = async () => noRealDb();
pool.connect = async () => noRealDb();

const T = require(path.join(SRC, 'store/campaignTimeline'));
const store = require(path.join(SRC, 'store'));
const logic = require(path.join(SRC, 'store/logic'));
const jwt = require(require.resolve('jsonwebtoken', { paths: [SRC] }));
const app = require(path.join(SRC, 'app'));
let web;

const G = [
    { key: 'g1', products: ['L23'], blocks: [{ platform: 'TikTok', products: ['L23', 'JNP2'] }] },
    { key: 'g2', products: ['L10A'], blocks: [{ platform: 'Facebook', products: ['L10A'] }] }
];
const base = { today: '2026-11-30', groups: G, creator: 'แพรว', isAdmin: false, at: '2026-11-30T03:00:00.000Z' };
const ALL_READY = { L23: { status: 'ready' }, JNP2: { status: 'ready' }, L10A: { status: 'ready' } };

// ---------------- สูตร ----------------
test('วันที่: isDay / addDays / daysBetween ข้ามเดือน-ปี-อธิกสุรทิน · dayTH = วันที่ไทยของ timestamp', () => {
    assert.equal(T.isDay('2026-02-29'), false);
    assert.equal(T.isDay('2028-02-29'), true);
    assert.equal(T.isDay('2026-12-1'), false);
    assert.equal(T.isDay(null), false);
    assert.equal(T.addDays('2026-11-30', 21), '2026-12-21');
    assert.equal(T.addDays('2026-12-12', 21), '2027-01-02');
    assert.equal(T.daysBetween('2026-11-30', '2026-12-21'), 21);
    assert.equal(T.dayTH('2026-11-30T18:30:00.000Z'), '2026-12-01', '01:30 เวลาไทย = วันถัดไป');
});

test('สร้าง: วันลงคลิป ≥ วันนี้ + 21 · ของยังไม่พร้อม = นับจากวันที่ของเข้า (ตัวที่ช้าสุด) · ต้องบอกความพร้อมครบทุกตัว', () => {
    let r = T.buildCreateTimeline({ ...base, start: '2026-12-20', end: '2027-01-10', items: ALL_READY });
    assert.equal(r.error.key, 'TIMELINE_TOO_SOON');
    assert.equal(r.error.earliest, '2026-12-21');
    r = T.buildCreateTimeline({ ...base, start: '2026-12-21', end: '2027-01-21', items: ALL_READY });
    assert.deepEqual([r.timeline.created_day, r.timeline.anchor_date, r.timeline.lead_days], ['2026-11-30', '2026-11-30', 21]);
    assert.deepEqual(r.timeline.original, { start: '2026-12-21', end: '2027-01-21' });
    assert.deepEqual(Object.keys(r.product_check.items).sort(), ['JNP2', 'L10A', 'L23']);
    assert.equal(r.product_check.items.L23.by_name, 'แพรว');
    const items = { ...ALL_READY, JNP2: { status: 'pending', eta: '2026-12-12' }, L10A: { status: 'pending', eta: '2026-12-05' } };
    r = T.buildCreateTimeline({ ...base, start: '2027-01-01', end: '2027-01-20', items });
    assert.equal(r.error.earliest, '2027-01-02', 'นับจากของตัวที่เข้าช้าสุด 12 ธ.ค.');
    assert.match(r.error.message, /นับจากวันที่ของเข้า/);
    r = T.buildCreateTimeline({ ...base, start: '2027-01-02', end: '2027-02-02', items });
    assert.equal(r.timeline.anchor_date, '2026-12-12');
    for (const [bad, re] of [
        [{ ...ALL_READY, JNP2: undefined }, /บอกความพร้อมของสินค้า JNP2/],
        [{ ...ALL_READY, JNP2: { status: 'pending' } }, /JNP2: ใส่วันที่คาดว่าของจะเข้า/],
        [{ ...ALL_READY, JNP2: { status: 'pending', eta: '2026-11-29' } }, /ต้องไม่ก่อนวันนี้/],
        [{ ...ALL_READY, JNP2: { status: 'maybe' } }, /บอกความพร้อม/]
    ]) assert.match(T.buildCreateTimeline({ ...base, start: '2027-03-01', end: '2027-03-10', items: bad }).error.message, re);
    assert.match(T.buildCreateTimeline({ ...base, creator: ' ', start: '2027-03-01', end: '2027-03-10', items: ALL_READY }).error.message, /Project Owner/);
    assert.match(T.buildCreateTimeline({ ...base, start: '', end: '2027-03-10', items: ALL_READY }).error.message, /วันเริ่มลงคลิป/);
    assert.match(T.buildCreateTimeline({ ...base, start: '2027-03-10', end: '2027-03-01', items: ALL_READY }).error.message, /วันจบ/);
    // แคมเปญที่ยังไม่มีสินค้า = ไม่ต้องบอกความพร้อม
    r = T.buildCreateTimeline({ ...base, groups: [], start: '2026-12-21', end: '2027-01-21', items: undefined });
    assert.equal(r.product_check, null);
});

test('สร้าง: วันจบห่างจากวันเริ่มลงคลิป ≥ 1 เดือน · งานสั้น (เช่น อีเว้นท์) ต้องใส่หมายเหตุ ใครสร้างก็ได้ (17 ธ.ค. 2026)', () => {
    // บวกเดือนแบบปฏิทิน · วันที่เกินเดือนปลายทาง = วันสุดท้ายของเดือน
    for (const [d, want] of [['2026-12-21', '2027-01-21'], ['2026-12-31', '2027-01-31'], ['2027-01-31', '2027-02-28'], ['2028-01-31', '2028-02-29'], ['2026-11-30', '2026-12-30'], ['2027-03-31', '2027-04-30']]) {
        assert.equal(T.minEndDay(d), want, d);
    }
    assert.equal(T.addMonths('2026-12-15', 2), '2027-02-15');
    let r = T.buildCreateTimeline({ ...base, start: '2026-12-21', end: '2027-01-20', items: ALL_READY });
    assert.deepEqual([r.error.code, r.error.key, r.error.min_end], [400, 'TIMELINE_END_TOO_SOON', '2027-01-21']);
    assert.match(r.error.message, /อย่างน้อย 1 เดือน \(จบได้ตั้งแต่ 2027-01-21\).*งานสั้น/);
    r = T.buildCreateTimeline({ ...base, start: '2026-12-21', end: '2027-01-21', items: ALL_READY });
    assert.equal(r.timeline.short, undefined, 'ครบ 1 เดือนพอดี = ผ่าน ไม่ต้องมีหมายเหตุ');
    assert.equal(T.buildCreateTimeline({ ...base, start: '2026-12-21', end: '2026-12-23', items: ALL_READY, short: { note: 'งาน' } }).error.key,
        'TIMELINE_END_TOO_SOON', 'หมายเหตุสั้นเกิน');
    assert.equal(T.buildCreateTimeline({ ...base, start: '2026-12-21', end: '2026-12-23', items: ALL_READY, short: { note: 12345 } }).timeline.short.note, '12345');
    assert.equal(T.buildCreateTimeline({ ...base, start: '2026-12-21', end: '2026-12-23', items: ALL_READY, short: 'อีเว้นท์ 23 ธ.ค.' }).error.key,
        'TIMELINE_END_TOO_SOON', 'ส่งเป็นสตริงตรง ๆ ไม่นับ');
    // member (base.isAdmin = false) ใส่หมายเหตุแล้วผ่าน · เก็บใน timeline.short
    r = T.buildCreateTimeline({ ...base, start: '2026-12-21', end: '2026-12-23', items: ALL_READY, short: { note: '  งานอีเว้นท์เปิดตัวสินค้า 23 ธ.ค.  ' } });
    assert.deepEqual(r.timeline.short, { note: 'งานอีเว้นท์เปิดตัวสินค้า 23 ธ.ค.', min_end: '2027-01-21' });
    assert.deepEqual(r.timeline.original, { start: '2026-12-21', end: '2026-12-23' });
    assert.ok(T.buildCreateTimeline({ ...base, start: '2026-12-21', end: '2026-12-21', items: ALL_READY, short: { note: 'อีเว้นท์วันเดียว' } }).timeline, 'จบวันเดียวกับวันลงคลิปได้');
    // วันจบไกลพอแล้ว = ไม่เก็บหมายเหตุที่ส่งมา
    assert.equal(T.buildCreateTimeline({ ...base, start: '2026-12-21', end: '2027-02-01', items: ALL_READY, short: { note: 'ส่งมาแต่ไม่ต้องใช้' } }).timeline.short, undefined);
    // ยังผิดกติกา 3 สัปดาห์ = แจ้งเรื่องวันลงคลิปก่อน · วันจบก่อนวันเริ่ม = แจ้งเรื่องนั้น
    assert.equal(T.buildCreateTimeline({ ...base, start: '2026-12-20', end: '2026-12-22', items: ALL_READY }).error.key, 'TIMELINE_TOO_SOON');
    assert.match(T.buildCreateTimeline({ ...base, start: '2026-12-25', end: '2026-12-22', items: ALL_READY, short: { note: 'งานอีเว้นท์' } }).error.message, /ไม่ก่อนวันเริ่มลงคลิป/);
    // admin ข้ามกติกา 3 สัปดาห์ + งานสั้น พร้อมกันได้ (เก็บทั้งคู่)
    r = T.buildCreateTimeline({ ...base, isAdmin: true, start: '2026-12-05', end: '2026-12-07', items: ALL_READY, override: { reason: 'แบรนด์เร่งด่วน' }, short: { note: 'อีเว้นท์ 7 ธ.ค.' } });
    assert.deepEqual([r.timeline.override.reason, r.timeline.short.note, r.timeline.short.min_end], ['แบรนด์เร่งด่วน', 'อีเว้นท์ 7 ธ.ค.', '2027-01-05']);
});

test('สร้าง: admin ข้ามกติกา 3 สัปดาห์ได้เมื่อใส่เหตุผล · member ข้ามไม่ได้', () => {
    const args = { ...base, start: '2026-12-05', end: '2027-01-10', items: ALL_READY, override: { reason: 'แบรนด์เร่งด่วน' } };
    assert.equal(T.buildCreateTimeline(args).error.key, 'TIMELINE_TOO_SOON', 'member');
    assert.equal(T.buildCreateTimeline({ ...args, isAdmin: true, override: { reason: 'ด่วน' } }).error.key, 'TIMELINE_TOO_SOON', 'เหตุผลสั้นเกิน');
    const r = T.buildCreateTimeline({ ...args, isAdmin: true });
    assert.deepEqual(r.timeline.override, { reason: 'แบรนด์เร่งด่วน', earliest: '2026-12-21' });
});

const created = T.buildCreateTimeline({ ...base, start: '2026-12-21', end: '2027-01-19', items: ALL_READY, short: { note: 'จบตามรอบโปรแบรนด์' } });
const ROW = () => ({ id: 80, name: 'แคมเปญ', status: 'Active', creator: 'แพรว', start_date: '2026-12-21', end_date: '2027-01-19', ad_groups: G,
    timeline: structuredClone(created.timeline), product_check: structuredClone(created.product_check), created_at: '2026-11-30T03:00:00.000Z' });
const ctx = { today: '2026-12-05', isAdmin: false, hasPosted: false, at: '2026-12-05T02:00:00.000Z' };
const move = over => ({ from: { start: '2026-12-21', end: '2027-01-19' }, to: { start: '2027-01-02', end: '2027-01-31' }, anchor_date: '2026-12-12',
    reason_type: 'product', reason: 'JNP2 ล็อตใหม่เข้า 12 ธ.ค.', by_name: 'แพรว', ...over });

test('เลื่อนออก: นับ 21 วันใหม่จากวันเริ่มนับใหม่ · เก็บประวัติครบ (เดิม → ใหม่ · เหตุผล · คน)', () => {
    const r = T.applyTimelineChange(ROW(), move(), ctx);
    assert.equal(r.error, undefined, JSON.stringify(r.error));
    assert.deepEqual([r.data.start_date, r.data.end_date, r.data.timeline.anchor_date], ['2027-01-02', '2027-01-31', '2026-12-12']);
    assert.deepEqual(r.change, { n: 1, kind: 'postpone', at: ctx.at, by_name: 'แพรว', on_behalf: undefined, reason_type: 'product', reason: 'JNP2 ล็อตใหม่เข้า 12 ธ.ค.',
        from: { start: '2026-12-21', end: '2027-01-19' }, to: { start: '2027-01-02', end: '2027-01-31' }, anchor_date: '2026-12-12' });
    assert.deepEqual(r.data.timeline.original, { start: '2026-12-21', end: '2027-01-19' }, 'แผนเดิมไม่เปลี่ยน');
    // ไม่ถึง 21 วันจากวันเริ่มนับใหม่
    assert.equal(T.applyTimelineChange(ROW(), move({ to: { start: '2027-01-01', end: '2027-01-31' } }), ctx).error.earliest, '2027-01-02');
    // วันเริ่มนับใหม่ย้อนหลัง / ไม่ใส่
    assert.match(T.applyTimelineChange(ROW(), move({ anchor_date: '2026-12-01' }), ctx).error.message, /ไม่ก่อนวันนี้/);
    assert.match(T.applyTimelineChange(ROW(), move({ anchor_date: undefined }), ctx).error.message, /วันเริ่มนับใหม่/);
});

test('เลื่อน: ต้องมีเหตุผล + ชื่อ · ชื่ออื่นต้องติ๊กทำแทน · ค่าเดิมไม่ตรง = 409 · จบ/ยกเลิกแล้วเลื่อนไม่ได้ · ยังไม่ล็อก = 409', () => {
    assert.match(T.applyTimelineChange(ROW(), move({ reason_type: 'x' }), ctx).error.message, /เลือกเหตุผล/);
    assert.match(T.applyTimelineChange(ROW(), move({ reason: 'สั้น' }), ctx).error.message, /อย่างน้อย 5/);
    assert.match(T.applyTimelineChange(ROW(), move({ by_name: '' }), ctx).error.message, /เลือกชื่อ/);
    assert.match(T.applyTimelineChange(ROW(), move({ by_name: 'มินต์' }), ctx).error.message, /ทำแทน/);
    const r = T.applyTimelineChange(ROW(), move({ by_name: 'มินต์', on_behalf: true }), ctx);
    assert.equal(r.change.on_behalf, true);
    const stale = T.applyTimelineChange(ROW(), move({ from: { start: '2026-12-22', end: '2027-01-19' } }), ctx);
    assert.deepEqual([stale.error.code, stale.error.key], [409, 'TIMELINE_STALE']);
    assert.match(T.applyTimelineChange({ ...ROW(), status: 'Completed' }, move(), ctx).error.message, /จบ \/ ยกเลิก/);
    assert.equal(T.applyTimelineChange({ ...ROW(), timeline: null }, move(), ctx).error.key, 'TIMELINE_NOT_LOCKED');
    assert.match(T.applyTimelineChange(ROW(), move({ to: { start: '2026-12-21', end: '2027-01-19' } }), ctx).error.message, /เหมือนเดิม/);
});

test('เลื่อน: แค่วันจบ = ไม่เช็ค 21 วัน · ดึงเข้า = ยึดวันเริ่มนับเดิม · มีคลิปลงแล้ว = แก้ได้แค่วันจบ (admin ได้) · กรอกวันผิด = typo', () => {
    let r = T.applyTimelineChange(ROW(), move({ to: { start: '2026-12-21', end: '2027-02-05' }, anchor_date: undefined, reason_type: 'brand', reason: 'แบรนด์ขอขยาย' }), ctx);
    assert.equal(r.change.kind, 'extend_end');
    const later = { ...ROW(), start_date: '2027-01-10', timeline: { ...created.timeline } };
    r = T.applyTimelineChange(later, { ...move({ reason_type: 'brand', reason: 'แบรนด์ขอเร็วขึ้น' }), from: { start: '2027-01-10', end: '2027-01-19' }, to: { start: '2026-12-25', end: '2027-01-19' } }, ctx);
    assert.equal(r.change.kind, 'pull_in');
    assert.equal(r.data.timeline.anchor_date, '2026-11-30');
    assert.equal(T.applyTimelineChange(later, { ...move({ reason_type: 'brand', reason: 'แบรนด์ขอเร็วขึ้น' }), from: { start: '2027-01-10', end: '2027-01-19' }, to: { start: '2026-12-20', end: '2027-01-19' } }, ctx).error.earliest, '2026-12-21');
    assert.match(T.applyTimelineChange(ROW(), move(), { ...ctx, hasPosted: true }).error.message, /ลงคลิปแล้ว/);
    assert.equal(T.applyTimelineChange(ROW(), move(), { ...ctx, hasPosted: true, isAdmin: true }).change.kind, 'postpone');
    r = T.applyTimelineChange(ROW(), move({ reason_type: 'typo', reason: 'กรอกวันพลาดตอนสร้าง' }), ctx);
    assert.equal(r.change.kind, 'typo');
    assert.equal(r.data.timeline.anchor_date, '2026-11-30', 'กรอกวันผิดไม่ตั้งวันเริ่มนับใหม่ (ผลรีวิว)');
    // แก้วันผิด 1 วันหลังสร้างไปแล้ว 1 สัปดาห์ (ไม่ต้องมีวันเริ่มนับใหม่ · นับจากวันสร้างเดิม)
    r = T.applyTimelineChange(ROW(), move({ reason_type: 'typo', reason: 'ตั้งใจลง 22 ธ.ค.', anchor_date: undefined, to: { start: '2026-12-22', end: '2027-01-19' } }), { ...ctx, today: '2026-12-07' });
    assert.equal(r.error, undefined, JSON.stringify(r.error));
    assert.deepEqual([r.change.kind, r.data.timeline.anchor_date], ['typo', '2026-11-30']);
    // admin ข้ามกติกาตอนเลื่อน
    r = T.applyTimelineChange(ROW(), move({ to: { start: '2026-12-28', end: '2027-01-31' }, override: { reason: 'แบรนด์ให้ลงเร็ว' } }), { ...ctx, isAdmin: true });
    assert.deepEqual(r.change.override, { reason: 'แบรนด์ให้ลงเร็ว', earliest: '2027-01-02' });
});

test('เลื่อน / ดึงเข้า / แก้วันผิด: วันลงคลิปต้องห่างจากวันที่ของเข้าของสินค้าที่ยังไม่พร้อมอย่างน้อย 21 วันเสมอ (ผลรีวิว)', () => {
    const pending = { ...ROW(), product_check: { items: { L23: { status: 'pending', eta: '2026-12-20' } } } };
    // เลื่อนโดยตั้งวันเริ่มนับก่อนวันที่ของเข้า = ไม่ได้
    let r = T.applyTimelineChange(pending, move({ reason_type: 'brand', reason: 'แบรนด์ขอเลื่อน', anchor_date: '2026-12-05', to: { start: '2026-12-28', end: '2027-01-26' } }), ctx);
    assert.deepEqual([r.error.key, r.error.earliest], ['TIMELINE_TOO_SOON', '2027-01-10']);
    r = T.applyTimelineChange(pending, move({ anchor_date: '2026-12-20', to: { start: '2027-01-10', end: '2027-02-07' } }), ctx);
    assert.equal(r.change.anchor_date, '2026-12-20');
    // admin ข้ามได้พร้อมเหตุผล
    r = T.applyTimelineChange(pending, move({ reason_type: 'brand', reason: 'แบรนด์ขอเลื่อน', anchor_date: '2026-12-05', to: { start: '2026-12-28', end: '2027-01-26' }, override: { reason: 'แบรนด์ส่งของเองตรงถึง KOL' } }), { ...ctx, isAdmin: true });
    assert.equal(r.error, undefined);
    // ดึงเข้า: วันเริ่มนับ = max(เดิม, วันที่ของเข้า)
    const later = { ...pending, start_date: '2027-01-20' };
    r = T.applyTimelineChange(later, { ...move({ reason_type: 'brand', reason: 'แบรนด์ขอเร็วขึ้น' }), from: { start: '2027-01-20', end: '2027-01-19' }, to: { start: '2027-01-05', end: '2027-01-31' } }, ctx);
    assert.equal(r.error.earliest, '2027-01-10');
    r = T.applyTimelineChange(later, { ...move({ reason_type: 'brand', reason: 'แบรนด์ขอเร็วขึ้น' }), from: { start: '2027-01-20', end: '2027-01-19' }, to: { start: '2027-01-12', end: '2027-01-31' } }, ctx);
    assert.deepEqual([r.change.kind, r.data.timeline.anchor_date], ['pull_in', '2026-12-20']);
});

test('สร้าง: ฟอร์มรุ่นเก่าที่เปิดค้าง (ไม่ส่ง product_readiness เลย) = 409 STALE_FORM บอกให้กด F5 (ผลรีวิว)', () => {
    const r = T.buildCreateTimeline({ ...base, start: '2026-12-21', end: '2027-01-10', items: undefined });
    assert.deepEqual([r.error.code, r.error.key], [409, 'STALE_FORM']);
    assert.match(r.error.message, /F5/);
});

test('สินค้าพร้อมส่ง: อัปเดตทีละรหัส · รหัสนอกแคมเปญ / ไม่พร้อมไม่มีวันที่ = error · ชื่ออื่นติ๊กทำแทน · log ต่อท้าย', () => {
    let r = T.applyProductCheck(ROW(), { items: { JNP2: { status: 'pending', eta: '2026-12-20', note: 'รอล็อตใหม่' } }, by_name: 'แพรว' }, { today: '2026-12-05', at: 'A' });
    assert.deepEqual(r.data.product_check.items.JNP2, { status: 'pending', eta: '2026-12-20', note: 'รอล็อตใหม่', by_name: 'แพรว', at: 'A' });
    assert.equal(r.data.product_check.items.L23.status, 'ready', 'ตัวอื่นไม่เปลี่ยน');
    assert.equal(r.data.product_check.log.length, 2);
    assert.match(r.data.product_check.log[1].text, /JNP2 ยังไม่พร้อม \(คาดเข้า 2026-12-20\)/);
    assert.match(T.applyProductCheck(ROW(), { items: { XX9: { status: 'ready' } }, by_name: 'แพรว' }, { today: '2026-12-05', at: 'A' }).error.message, /ไม่ได้อยู่ในแคมเปญนี้/);
    assert.match(T.applyProductCheck(ROW(), { items: { JNP2: { status: 'pending' } }, by_name: 'แพรว' }, { today: '2026-12-05', at: 'A' }).error.message, /วันที่คาดว่าของจะเข้า/);
    assert.match(T.applyProductCheck(ROW(), { items: { JNP2: { status: 'ready' } }, by_name: 'มินต์' }, { today: '2026-12-05', at: 'A' }).error.message, /ทำแทน/);
    assert.match(T.applyProductCheck(ROW(), { items: {}, by_name: 'แพรว' }, { today: '2026-12-05', at: 'A' }).error.message, /ไม่มีสินค้า/);
    r = T.applyProductCheck({ ...ROW(), product_check: null }, { items: { L23: { status: 'ready' } }, by_name: 'มินต์', on_behalf: true }, { today: '2026-12-05', at: 'B' });
    assert.equal(r.data.product_check.log[0].on_behalf, true);
});

test('แคมเปญเดิมกดล็อก: วันที่ 0 = วันที่สร้างจริง · ไม่บังคับ 21 วัน · ต้องมีวันที่ก่อน · ล็อกซ้ำไม่ได้', () => {
    const legacy = { ...ROW(), timeline: null, created_at: '2026-10-01T05:00:00.000Z', start_date: '2026-10-10', end_date: '2026-11-10' };
    const r = T.lockLegacyTimeline(legacy, { at: 'L' });
    assert.deepEqual([r.data.timeline.created_day, r.data.timeline.anchor_date, r.data.timeline.legacy], ['2026-10-01', '2026-10-01', true]);
    assert.match(T.lockLegacyTimeline({ ...legacy, start_date: null }, { at: 'L' }).error.message, /ใส่วันเริ่มลงคลิป/);
    assert.match(T.lockLegacyTimeline(ROW(), { at: 'L' }).error.message, /ล็อกอยู่แล้ว/);
});

test('แคมเปญที่ล็อกแล้ว: PUT เปลี่ยนวันที่ / ชื่อคนสร้าง = ข้อความ · ค่าเดิม / ไม่ส่งมา = ผ่าน · แคมเปญเดิม = ผ่าน', () => {
    assert.match(T.lockedFieldChange(ROW(), { start_date: '2026-12-22' }), /ถูกล็อก/);
    assert.match(T.lockedFieldChange(ROW(), { end_date: '' }), /ถูกล็อก/);
    assert.match(T.lockedFieldChange(ROW(), { creator: 'มินต์' }), /คนสร้าง/);
    assert.equal(T.lockedFieldChange(ROW(), { start_date: '2026-12-21', end_date: '2027-01-19', creator: ' แพรว ' }), null);
    assert.equal(T.lockedFieldChange(ROW(), { name: 'ชื่อใหม่' }), null);
    assert.equal(T.lockedFieldChange({ ...ROW(), timeline: null }, { start_date: '2020-01-01' }), null);
});

test('หน้าเว็บคิดสูตรเดียวกับ server (วันที่ · วันเริ่มนับ · วันลงคลิปเร็วสุด · รหัสสินค้า) + สรุปไทม์ไลน์ / สถานะสินค้า', async () => {
    web = await import(pathToFileURL(path.join(__dirname, '../client/src/data/campaignTimeline.js')).href);
    for (const d of ['2026-02-29', '2028-02-29', '2026-12-31', 'x', '']) assert.equal(web.isDay(d), T.isDay(d), d);
    for (const [d, n] of [['2026-11-30', 21], ['2026-12-31', 1], ['2028-02-28', 1]]) assert.equal(web.addDays(d, n), T.addDays(d, n));
    for (let i = 0; i < 800; i += 3) { const d = T.addDays('2026-01-01', i); assert.equal(web.minEndDay(d), T.minEndDay(d), d); }
    assert.equal(web.MIN_END_MONTHS, T.MIN_END_MONTHS);
    assert.deepEqual(web.timelineInfo(ROW(), '2026-12-05').short, { note: 'จบตามรอบโปรแบรนด์', min_end: '2027-01-21' });
    assert.equal(web.timelineInfo({ start_date: '2026-12-21' }, '2026-12-01').short, null);
    const items = { A: { status: 'pending', eta: '2026-12-12' }, B: { status: 'pending', eta: '2026-12-02' }, C: { status: 'ready' } };
    assert.equal(web.readinessAnchor('2026-11-30', items), T.readinessAnchor('2026-11-30', items));
    assert.equal(web.earliestPost('2026-12-12'), T.earliestPost('2026-12-12'));
    assert.deepEqual(web.campaignProductCodes(G), T.campaignProductCodes(G));
    assert.equal(web.LEAD_DAYS, T.LEAD_DAYS);
    assert.deepEqual(web.REASONS, T.REASONS);
    assert.deepEqual(web.REASON_LABEL, T.REASON_LABEL);
    // สรุปที่หน้าเว็บ
    const after = T.applyTimelineChange(ROW(), move(), ctx);
    const proj = { ...ROW(), start_date: after.data.start_date, end_date: after.data.end_date, timeline: after.data.timeline };
    const ti = web.timelineInfo(proj, '2026-12-05');
    assert.deepEqual([ti.locked, ti.postponeCount, ti.daysToPost, ti.workDays, ti.anchor], [true, 1, 28, 21, '2026-12-12']);
    assert.equal(web.timelineInfo({ ...proj, timeline: { ...proj.timeline, changes: [...proj.timeline.changes, { n: 2, kind: 'typo' }] } }).postponeCount, 1, 'กรอกวันผิดไม่นับ');
    assert.equal(web.timelineInfo({ start_date: '2026-12-21' }, '2026-12-01').locked, false);
    const pc = T.applyProductCheck(ROW(), { items: { JNP2: { status: 'pending', eta: '2026-12-20' } }, by_name: 'แพรว' }, { today: '2026-12-05', at: 'A' }).data.product_check;
    const pi = web.productInfo({ ...ROW(), product_check: pc }, '2026-12-05');
    assert.deepEqual([pi.state, pi.pending.map(r => r.code), pi.tooLate.map(r => r.code), pi.overdue.length], ['pending', ['JNP2'], ['JNP2'], 0],
        '20 ธ.ค. + 21 = 10 ม.ค. เลยวันลงคลิป 21 ธ.ค.');
    assert.equal(web.productInfo({ ...ROW(), product_check: pc }, '2026-12-25').overdue.length, 1, 'เลยวันที่คาดว่าของเข้าแล้ว');
    assert.equal(web.productInfo({ ...ROW(), product_check: null }).state, 'none');
    assert.equal(web.suggestedAnchor({ ...ROW(), product_check: pc }, 'product', '2026-12-05'), '2026-12-20');
    assert.equal(web.suggestedAnchor({ ...ROW(), product_check: pc }, 'brand', '2026-12-05'), '2026-12-20', 'ทุกเหตุผลนับจากวันที่ของเข้า (server บังคับเหมือนกัน)');
    assert.equal(web.suggestedAnchor({ ...ROW(), product_check: null }, 'brand', '2026-12-05'), '2026-12-05');
    // แคมเปญที่ยังไม่ล็อกคืนครบทุกช่อง (หน้าประวัติไม่พัง · ผลรีวิว)
    const un = web.timelineInfo({ start_date: '2026-12-21', timeline: null }, '2026-12-01');
    assert.deepEqual([un.locked, un.changes, un.postponeCount, un.workDays], [false, [], 0, null]);
    assert.deepEqual(web.readinessProblems(['A', 'B', 'C'], { A: { status: 'pending' }, B: { status: 'pending', eta: '2026-11-01' } }, '2026-11-30').length, 3);
});

// ---------------- เส้นทาง (route) ----------------
let server, baseUrl;
const adminToken = jwt.sign({ id: 7, role: 'admin', team_id: 1 }, process.env.JWT_SECRET);
const ADMIN = { id: 7, username: 'fixture', role: 'admin', team_id: 1, is_active: true, status: 'active' };
const MEMBER = { id: 7, username: 'fixture', role: 'member', team_id: 1, brands: ['Beauterry'], is_active: true, status: 'active' };
let who = ADMIN, P = null, createdFields = [], logs = [], subs = [];
before(async () => {
    store.users.findById = async () => ({ ...who });
    store.projects.findByIdFull = async id => (P && String(id) === String(P.id) ? structuredClone(P) : null);
    store.projects.create = async fields => { createdFields.push(structuredClone(fields)); return { id: 99, ...structuredClone(fields) }; };
    store.projects.update = async (id, patch) => ({ ...P, ...patch });
    store.projects.updateTimeline = async (id, fn) => {
        if (!P || String(id) !== String(P.id)) return null;
        const out = fn(structuredClone(P));
        if (!out || out.error) return out;
        Object.assign(P, structuredClone(out.data));
        return { ...out, row: structuredClone(P) };
    };
    store.submissions.listByProject = async () => structuredClone(subs);
    store.activity.log = async e => { logs.push(e); };
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    // รอซ็อกเก็ตปิดจริงก่อนจบ — ไม่งั้น --test-force-exit (build.cjs ตอน deploy) บน Windows แครช libuv UV_HANDLE_CLOSING
    const until = Date.now() + 3000;
    while (process.getActiveResourcesInfo().includes('TCPSocketWrap') && Date.now() < until) await new Promise(r => setTimeout(r, 10));
    await new Promise(r => setTimeout(r, 300));
    await pool.end();
    fs.rmSync(process.env.UPLOAD_DIR, { recursive: true, force: true });
});
beforeEach(() => { who = ADMIN; createdFields = []; logs = []; subs = []; P = { ...ROW(), brand: 'Beauterry', team_id: 1, campaign_type: 'kol' }; });
const call = (method, url, body) => fetch(baseUrl + url, { method, headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
const day = n => logic.todayTH && new Date(Date.parse(logic.todayTH() + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);

test('POST /api/projects (KOL): ตรวจกติกาแล้วล็อกไทม์ไลน์ · ค่า timeline ที่ส่งมาเองไม่ใช้ · Talent ไม่โดน', async () => {
    who = MEMBER;
    const body = { name: 'ใหม่', brand: 'Beauterry', ad_groups: G, creator: 'แพรว', start_date: day(20), end_date: day(60),
        product_readiness: ALL_READY, timeline: { hacked: true }, timeline_override: { reason: 'อยากเร็ว ๆ' } };
    let r = await call('POST', '/api/projects', body);
    assert.equal(r.status, 400);
    const j = await r.json();
    assert.deepEqual([j.code, j.earliest], ['TIMELINE_TOO_SOON', day(21)], 'member ส่ง override มาก็ไม่ผ่าน');
    r = await call('POST', '/api/projects', { ...body, start_date: day(21) });
    assert.equal(r.status, 201, await r.clone().text());
    const f = createdFields.at(-1);
    assert.equal(f.timeline.hacked, undefined);
    assert.equal(f.timeline.original.start, day(21));
    assert.equal(f.product_check.items.JNP2.status, 'ready');
    assert.equal('product_readiness' in f, false);
    assert.match(logs.at(-1).summary, /ล็อกไทม์ไลน์/);
    assert.equal(f.timeline.short, undefined);
    // วันจบไม่ถึง 1 เดือน: ไม่มีหมายเหตุ = 400 · member ใส่หมายเหตุ = ผ่าน + เก็บ + ประวัติ
    r = await call('POST', '/api/projects', { ...body, start_date: day(21), end_date: day(23) });
    assert.equal(r.status, 400);
    assert.equal((await r.json()).code, 'TIMELINE_END_TOO_SOON');
    r = await call('POST', '/api/projects', { ...body, start_date: day(21), end_date: day(23), timeline_short: { note: 'งานอีเว้นท์ที่สยาม' } });
    assert.equal(r.status, 201, await r.clone().text());
    assert.equal(createdFields.at(-1).timeline.short.note, 'งานอีเว้นท์ที่สยาม');
    assert.equal('timeline_short' in createdFields.at(-1), false, 'ไม่เก็บช่องดิบ');
    assert.match(logs.at(-1).summary, /งานสั้น \(จบก่อน 1 เดือน\): งานอีเว้นท์ที่สยาม/);
    // admin ข้ามได้
    who = ADMIN;
    r = await call('POST', '/api/projects', { ...body, start_date: day(5), timeline_override: { reason: 'แบรนด์เร่งด่วน' } });
    assert.equal(r.status, 201);
    assert.equal(createdFields.at(-1).timeline.override.reason, 'แบรนด์เร่งด่วน');
    // งาน Talent ไม่มีกติกานี้
    r = await call('POST', '/api/projects', { name: 'จ้าง', brand: 'Beauterry', campaign_type: 'other', creator: 'แพรว', hire_items: [] });
    assert.equal(r.status, 201);
    assert.equal(createdFields.at(-1).timeline, undefined);
});

test('PUT /api/projects/:id: แคมเปญที่ล็อกแล้วแก้วันที่ไม่ได้ (409 TIMELINE_LOCKED) · ส่ง timeline มาเองถูกตัดทิ้ง · ค่าเดิมผ่าน', async () => {
    let r = await call('PUT', '/api/projects/80', { start_date: '2026-12-25' });
    assert.equal(r.status, 409);
    assert.equal((await r.json()).code, 'TIMELINE_LOCKED');
    r = await call('PUT', '/api/projects/80', { name: 'ชื่อใหม่', start_date: '2026-12-21', end_date: '2027-01-19', timeline: null, product_check: null });
    assert.equal(r.status, 200);
    const d = (await r.json()).data;
    assert.equal(d.name, 'ชื่อใหม่');
    assert.equal('timeline' in d && d.timeline === null, false, 'timeline ไม่ถูกล้าง');
    P.timeline = null;
    assert.equal((await call('PUT', '/api/projects/80', { start_date: '2026-12-25' })).status, 200, 'แคมเปญเดิมแก้วันได้');
});

test('POST /:id/timeline + PUT /:id/product-check + POST /:id/timeline/lock: บันทึก + ประวัติ (activity) · error ส่งต่อพร้อมรหัส', async (t) => {
    // Keep the HTTP handler on the same Bangkok date as the campaign fixture.
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse(base.at) });
    let r = await call('POST', '/api/projects/80/timeline', move({ by_name: 'มินต์', on_behalf: true }));
    assert.equal(r.status, 200, await r.clone().text());
    assert.equal((await r.json()).data.start_date, '2027-01-02');
    assert.match(logs.at(-1).summary, /เลื่อนไทม์ไลน์: ลงคลิป 21\/12\/2026 → 2\/1\/2027 · จบ 19\/1\/2027 → 31\/1\/2027 · เหตุผล: สินค้าไม่พร้อมส่ง — JNP2 ล็อตใหม่เข้า 12 ธ.ค. \(โดย มินต์ ทำแทน แพรว\)/);
    assert.equal(logs.at(-1).action, 'timeline');
    r = await call('POST', '/api/projects/80/timeline', move());
    assert.equal(r.status, 409, 'ค่าเดิมเปลี่ยนไปแล้ว');
    assert.equal((await r.json()).code, 'TIMELINE_STALE');
    r = await call('PUT', '/api/projects/80/product-check', { items: { JNP2: { status: 'pending', eta: day(10) } }, by_name: 'แพรว' });
    assert.equal(r.status, 200);
    assert.match(logs.at(-1).summary, /สินค้าพร้อมส่ง: JNP2 ยังไม่พร้อม/);
    // มีคลิปลงแล้ว: member เปลี่ยนวันลงคลิปไม่ได้
    who = MEMBER; subs = [{ id: 1, post_url: 'https://www.tiktok.com/@a/video/1' }];
    r = await call('POST', '/api/projects/80/timeline', move({ from: { start: '2027-01-02', end: '2027-01-31' }, to: { start: '2027-01-20', end: '2027-02-10' }, anchor_date: day(1) }));
    assert.equal(r.status, 400);
    // แคมเปญเดิมกดล็อก
    P.timeline = null; who = ADMIN;
    r = await call('POST', '/api/projects/80/timeline/lock');
    assert.equal(r.status, 200);
    assert.equal(P.timeline.legacy, true);
    assert.equal((await call('POST', '/api/projects/80/timeline/lock')).status, 400, 'ล็อกซ้ำไม่ได้');
    // KOL รายคน / งาน Talent ไม่มีเส้นนี้
    P.campaign_type = 'other';
    assert.equal((await call('POST', '/api/projects/80/timeline/lock')).status, 400);
    assert.equal((await call('POST', '/api/projects/81/timeline', move())).status, 404);
});
