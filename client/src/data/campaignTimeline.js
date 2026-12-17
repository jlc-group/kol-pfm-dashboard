// ไทม์ไลน์ล็อก + สินค้าพร้อมส่ง ของแคมเปญ KOL (30 พ.ย. 2026)
// สูตรวันที่ชุดเดียวกับ server/src/store/campaignTimeline.js — แก้ต้องแก้คู่กัน (tests/campaign-timeline.test.cjs เทียบผลสองฝั่ง)
// วันที่เป็น YYYY-MM-DD ตามเวลาไทย · คิดเลขวันแบบ UTC ล้วน
//   วันที่ 0 = วันที่กดสร้าง · วันเริ่มนับ = วันที่ 0 หรือวันที่ของเข้าตัวที่ช้าที่สุด · วันลงคลิปเร็วสุด = วันเริ่มนับ + 21 วันปฏิทิน
//   เลื่อนไทม์ไลน์ = นับ 21 วันใหม่จากวันเริ่มนับใหม่ (สินค้าไม่พร้อม = วันที่ของเข้า · อื่น ๆ = วันที่กดเลื่อน) · admin ข้ามกติกาได้พร้อมเหตุผล

export const LEAD_DAYS = 21;
export const MIN_END_MONTHS = 1;   // วันจบ ≥ วันเริ่มลงคลิป + 1 เดือน (17 ธ.ค. 2026) · ไม่ถึง = งานสั้น ต้องมีหมายเหตุ
export const REASONS = ['product', 'brand', 'brief', 'kol', 'other', 'typo'];
export const REASON_LABEL = {
    product: 'สินค้าไม่พร้อมส่ง', brand: 'แบรนด์ขอเลื่อน', brief: 'บรีฟยังไม่เสร็จ',
    kol: 'KOL / เอเจนซี่ขอเลื่อน', other: 'อื่น ๆ', typo: 'กรอกวันผิด'
};

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export function isDay(s) {
    if (typeof s !== 'string' || !DAY_RE.test(s)) return false;
    const d = new Date(s + 'T00:00:00Z');
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
export function addDays(day, n) {
    const d = new Date(day + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
}
// บวกเดือนแบบปฏิทิน — วันที่เกินจำนวนวันของเดือนปลายทาง = วันสุดท้ายของเดือน (31 ม.ค. + 1 เดือน = 28/29 ก.พ.)
export function addMonths(day, n) {
    const [y, m, d] = day.split('-').map(Number);
    const first = new Date(Date.UTC(y, m - 1 + n, 1));
    const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
    first.setUTCDate(Math.min(d, last));
    return first.toISOString().slice(0, 10);
}
// วันจบแคมเปญเร็วสุดแบบปกติ = วันเริ่มลงคลิป + 1 เดือน (ผู้ใช้สั่ง 17 ธ.ค. 2026) · เร็วกว่านี้ = งานสั้น ต้องมีหมายเหตุ
export const minEndDay = start => addMonths(start, MIN_END_MONTHS);
export const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
const maxDay = (...ds) => ds.filter(isDay).sort().pop() || null;
// วันนี้ตามเวลาไทย (เหมือน server todayTH) — เครื่องที่ตั้งเขตเวลาอื่นก็ได้วันเดียวกับ server
export const todayTH = (now = Date.now()) => new Date(now + 7 * 3600 * 1000).toISOString().slice(0, 10);

/** รหัสสินค้าทั้งหมดของแคมเปญ (ทุกกลุ่ม ทุก Platform) — ลำดับตามที่เจอ */
export function campaignProductCodes(groups) {
    const set = new Set();
    (Array.isArray(groups) ? groups : []).forEach(g => {
        (g && Array.isArray(g.products) ? g.products : []).forEach(c => { if (c) set.add(String(c)); });
        (g && Array.isArray(g.blocks) ? g.blocks : []).forEach(b => (b && Array.isArray(b.products) ? b.products : []).forEach(c => { if (c) set.add(String(c)); }));
    });
    return [...set];
}

/** วันเริ่มนับ = วันนี้ หรือวันที่ของเข้าตัวที่ช้าที่สุดของสินค้าที่ยังไม่พร้อม */
export function readinessAnchor(today, items) {
    const etas = Object.values(items || {}).filter(i => i && i.status === 'pending' && isDay(i.eta)).map(i => i.eta);
    return maxDay(today, ...etas);
}
export const earliestPost = anchor => addDays(anchor, LEAD_DAYS);

/** ความพร้อมที่กรอกในฟอร์มสร้าง: รหัสที่ยังไม่ได้บอก / บอกไม่ครบ (ไม่พร้อมแต่ไม่มีวันที่ / วันที่ย้อนหลัง) */
export function readinessProblems(codes, items, today) {
    const out = [];
    (codes || []).forEach(code => {
        const it = (items || {})[code];
        if (!it || (it.status !== 'ready' && it.status !== 'pending')) out.push(`${code}: บอกว่าพร้อมส่งแล้ว หรือวันที่คาดว่าของจะเข้า`);
        else if (it.status === 'pending' && !isDay(it.eta)) out.push(`${code}: ใส่วันที่คาดว่าของจะเข้า`);
        else if (it.status === 'pending' && it.eta < today) out.push(`${code}: วันที่ของเข้าต้องไม่ก่อนวันนี้ (ของเข้าแล้ว = เลือกพร้อมส่ง)`);
    });
    return out;
}

/**
 * สรุปไทม์ไลน์ของแคมเปญสำหรับหน้าเว็บ
 * locked = มีกติกา (สร้างหลัง 30 พ.ย. หรือกดล็อกแล้ว) · legacy = แคมเปญเดิมที่ยังไม่ล็อก
 */
export function timelineInfo(project, today = todayTH()) {
    const tl = project && project.timeline && typeof project.timeline === 'object' ? project.timeline : null;
    const start = project && project.start_date ? String(project.start_date).slice(0, 10) : null;
    const end = project && project.end_date ? String(project.end_date).slice(0, 10) : null;
    // ยังไม่ล็อก: คืนครบทุกช่อง (หน้าเว็บอ่าน changes / postponeCount ได้เสมอ — แคมเปญเดิมที่เคยบอกสินค้าแล้วเปิดประวัติต้องไม่พัง · ผลรีวิว)
    if (!tl) return { locked: false, legacy: false, start, end, anchor: null, earliest: null, createdDay: null, original: null, override: null, short: null,
        changes: [], postponeCount: 0, daysToPost: start ? daysBetween(today, start) : null, workDays: null };
    const changes = Array.isArray(tl.changes) ? tl.changes : [];
    const anchor = tl.anchor_date || tl.created_day || null;
    const earliest = anchor ? earliestPost(anchor) : null;
    return {
        locked: true, legacy: !!tl.legacy, start, end, anchor, earliest,
        createdDay: tl.created_day || null, original: tl.original || null, override: tl.override || null,
        short: tl.short || null,   // งานสั้น (จบก่อน 1 เดือน) + หมายเหตุของผู้สร้าง
        changes,
        // กรอกวันผิด (typo) ไม่นับเป็นการเลื่อน
        postponeCount: changes.filter(c => c && c.kind !== 'typo').length,
        daysToPost: start ? daysBetween(today, start) : null,
        // KOL มีเวลาทำงานกี่วัน (วันเริ่มนับ → วันลงคลิป) · ไม่ถึง 21 = แคมเปญเดิมที่ล็อกทีหลัง / admin ข้ามกติกา
        workDays: anchor && start ? daysBetween(anchor, start) : null
    };
}

/**
 * สถานะสินค้าพร้อมส่ง
 * state: none (ยังไม่เคยบอก) · unknown (มีรหัสที่ยังไม่บอก) · pending (มีของยังไม่พร้อม) · ready (พร้อมทุกตัว)
 * tooLate = ของที่ยังไม่พร้อมเข้าช้าเกินไป (วันที่ของเข้า + 21 > วันลงคลิป) → ควรเลื่อนไทม์ไลน์
 * overdue = เลยวันที่คาดว่าของจะเข้าแล้วแต่ยังไม่ได้อัปเดตว่าพร้อม
 */
export function productInfo(project, today = todayTH()) {
    const codes = campaignProductCodes(project && project.ad_groups);
    const pc = project && project.product_check && typeof project.product_check === 'object' ? project.product_check : null;
    const items = (pc && pc.items) || {};
    const rows = codes.map(code => ({ code, ...(items[code] || { status: null }) }));
    const pending = rows.filter(r => r.status === 'pending');
    const unknown = rows.filter(r => r.status !== 'ready' && r.status !== 'pending');
    const start = project && project.start_date ? String(project.start_date).slice(0, 10) : null;
    const tooLate = start ? pending.filter(r => isDay(r.eta) && earliestPost(r.eta) > start) : [];
    const overdue = pending.filter(r => isDay(r.eta) && r.eta < today);
    const state = !pc ? 'none' : unknown.length ? 'unknown' : pending.length ? 'pending' : 'ready';
    return { codes, rows, pending, unknown, tooLate, overdue, state, log: (pc && Array.isArray(pc.log)) ? pc.log : [] };
}

/** วันที่ของเข้าตัวที่ช้าที่สุดของสินค้าที่ยังไม่พร้อม (null = พร้อมครบ / ไม่เคยบอก) — วันลงคลิปต้องห่างจากวันนี้อย่างน้อย 21 วันเสมอ */
export function pendingEtaOf(project) {
    return maxDay(...productInfo(project).pending.map(r => r.eta));
}
/** วันเริ่มนับที่แนะนำตอนเลื่อน = วันนี้ หรือวันที่ของเข้าตัวที่ช้าที่สุด (ทุกเหตุผล — server บังคับเหมือนกัน · ผลรีวิว) */
export function suggestedAnchor(project, reasonType, today = todayTH()) {
    return maxDay(today, pendingEtaOf(project)) || today;
}
