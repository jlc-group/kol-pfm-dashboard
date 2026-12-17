/**
 * ไทม์ไลน์ล็อก + สินค้าพร้อมส่ง ของแคมเปญ KOL (30 พ.ย. 2026)
 *
 * กติกาที่ผู้ใช้ตั้ง (ตอบคำถามแล้ว 30 พ.ย.):
 *   1. นับวันทำงานจริงจากวันที่กดสร้างแคมเปญ (วันที่ 0 = วันนี้ตามเวลาไทย ของ server ไม่รับจากหน้าเว็บ)
 *   2+3. วันเริ่มลงคลิป (โพสต์จริง) ต้องไม่ก่อนวันเริ่มนับ + 21 วันปฏิทิน
 *   4. ตอนสร้างต้องบอกความพร้อมของสินค้าทุกตัว: พร้อมส่งแล้ว / ยังไม่พร้อม + วันที่คาดว่าของจะเข้า
 *      มีของที่ยังไม่พร้อม = วันเริ่มนับ = วันที่ของเข้าตัวที่ช้าที่สุด (KOL ต้องได้ของก่อนถึงจะเริ่มทำงาน)
 *   5. เลื่อนไทม์ไลน์ต้องมีเหตุผล + ชื่อคนเลื่อน (ตั้งต้น = คนสร้าง · ชื่ออื่น = ติ๊ก "ทำแทน")
 *      เลื่อนออก = นับ 21 วันใหม่จากวันเริ่มนับใหม่ (สินค้าไม่พร้อม = วันที่ของเข้า · อื่น ๆ = วันที่กดเลื่อน)
 *   6. สร้างแล้วล็อกวันที่ทันที — ฟอร์มแก้แคมเปญแก้วันไม่ได้ เปลี่ยนได้ทางเดียวคือเลื่อนพร้อมเหตุผล
 *   admin ข้ามกติกา 21 วันได้ (ต้องใส่เหตุผล)
 *   7. (17 ธ.ค. 2026) วันจบแคมเปญต้องห่างจากวันเริ่มลงคลิปอย่างน้อย 1 เดือนปฏิทิน — งานที่ต้องจบเร็ว (เช่น งานอีเว้นท์)
 *      ผู้สร้างติ๊ก "งานสั้น" + ใส่หมายเหตุ (ใครสร้างก็ได้ ไม่ต้อง admin) · เก็บใน timeline.short · ใช้เฉพาะตอนสร้าง (เลื่อนไทม์ไลน์มีเหตุผลอยู่แล้ว)
 *
 * วันที่ทั้งหมดเป็นสตริง YYYY-MM-DD (เวลาไทย) คิดเลขวันแบบ UTC ล้วน — ไม่มี timezone มาเลื่อนวัน
 * หน้าเว็บมีสูตรเดียวกันที่ client/src/data/campaignTimeline.js (tests/campaign-timeline.test.cjs ยืนยันว่าตรงกัน) แก้ต้องแก้คู่กัน
 * ค่าที่เก็บ: projects.timeline (JSONB · NULL = แคมเปญเดิมที่ยังไม่ล็อก) · projects.product_check (JSONB · NULL = ยังไม่เคยบอก)
 */

const LEAD_DAYS = 21;
const MIN_END_MONTHS = 1;          // วันจบ ≥ วันเริ่มลงคลิป + 1 เดือน (ไม่ถึง = งานสั้น ต้องมีหมายเหตุ)
const MAX_AHEAD_DAYS = 366;          // วันเริ่มนับใหม่ / วันที่ของเข้า ไกลสุดจากวันนี้ (กันพิมพ์ปีผิด)
const REASON_MIN = 5, REASON_MAX = 500, NAME_MAX = 100, NOTE_MAX = 300, LOG_MAX = 60;
// เหตุผลการเลื่อน — label อยู่ที่หน้าเว็บ (TIMELINE_REASON_LABEL) · typo = กรอกวันผิด (ไม่นับเป็นการเลื่อน)
const REASONS = ['product', 'brand', 'brief', 'kol', 'other', 'typo'];
const REASON_LABEL = {
    product: 'สินค้าไม่พร้อมส่ง', brand: 'แบรนด์ขอเลื่อน', brief: 'บรีฟยังไม่เสร็จ',
    kol: 'KOL / เอเจนซี่ขอเลื่อน', other: 'อื่น ๆ', typo: 'กรอกวันผิด'
};

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
function isDay(s) {
    if (typeof s !== 'string' || !DAY_RE.test(s)) return false;
    const d = new Date(s + 'T00:00:00Z');
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
function addDays(day, n) {
    const d = new Date(day + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
}
// บวกเดือนแบบปฏิทิน — วันที่เกินจำนวนวันของเดือนปลายทาง = วันสุดท้ายของเดือน (31 ม.ค. + 1 เดือน = 28/29 ก.พ.)
function addMonths(day, n) {
    const [y, m, d] = day.split('-').map(Number);
    const first = new Date(Date.UTC(y, m - 1 + n, 1));
    const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
    first.setUTCDate(Math.min(d, last));
    return first.toISOString().slice(0, 10);
}
// วันจบแคมเปญเร็วสุดแบบปกติ = วันเริ่มลงคลิป + 1 เดือน (ผู้ใช้สั่ง 17 ธ.ค. 2026) · เร็วกว่านี้ = งานสั้น ต้องมีหมายเหตุ
const minEndDay = start => addMonths(start, MIN_END_MONTHS);
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
const maxDay = (...ds) => ds.filter(isDay).sort().pop() || null;
// วันที่ตามเวลาไทยของ timestamp (created_at) — แคมเปญเดิมที่กดล็อกทีหลังใช้วันที่สร้างจริงเป็นวันที่ 0
const dayTH = ts => { const t = Date.parse(ts); return Number.isNaN(t) ? null : new Date(t + 7 * 3600 * 1000).toISOString().slice(0, 10); };
const text = (v, max) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim().slice(0, max) : '');

/** รหัสสินค้าทั้งหมดของแคมเปญ (ทุกกลุ่ม ทุก Platform) */
function campaignProductCodes(groups) {
    const set = new Set();
    (Array.isArray(groups) ? groups : []).forEach(g => {
        (g && Array.isArray(g.products) ? g.products : []).forEach(c => { if (c) set.add(String(c)); });
        (g && Array.isArray(g.blocks) ? g.blocks : []).forEach(b => (b && Array.isArray(b.products) ? b.products : []).forEach(c => { if (c) set.add(String(c)); }));
    });
    return [...set];
}

/** วันเริ่มนับ = วันนี้ หรือวันที่ของเข้าตัวที่ช้าที่สุดของสินค้าที่ยังไม่พร้อม */
function readinessAnchor(today, items) {
    const etas = Object.values(items || {}).filter(i => i && i.status === 'pending' && isDay(i.eta)).map(i => i.eta);
    return maxDay(today, ...etas);
}
const earliestPost = anchor => addDays(anchor, LEAD_DAYS);

// ความพร้อมของสินค้า 1 ตัวที่ส่งมา → ค่าที่เก็บ หรือข้อความ error
function cleanItem(code, raw, today) {
    const status = raw && raw.status;
    if (status === 'ready') return { item: { status: 'ready', eta: null, note: text(raw.note, NOTE_MAX) || null } };
    if (status === 'pending') {
        if (!isDay(raw.eta)) return { error: `${code}: ใส่วันที่คาดว่าของจะเข้า` };
        if (raw.eta < today) return { error: `${code}: วันที่คาดว่าของจะเข้าต้องไม่ก่อนวันนี้ — ถ้าของเข้าแล้วให้เลือก "พร้อมส่งแล้ว"` };
        if (daysBetween(today, raw.eta) > MAX_AHEAD_DAYS) return { error: `${code}: วันที่คาดว่าของจะเข้าไกลเกินไป` };
        return { item: { status: 'pending', eta: raw.eta, note: text(raw.note, NOTE_MAX) || null } };
    }
    return { error: `บอกความพร้อมของสินค้า ${code}: พร้อมส่งแล้ว หรือวันที่คาดว่าของจะเข้า` };
}
const err = (code, message, extra = {}) => ({ error: { code, message, ...extra } });

/**
 * ตอนสร้างแคมเปญ KOL: ตรวจกติกา แล้วคืนค่า timeline + product_check ที่จะเก็บ
 * input: { start, end, today, groups, items, creator, isAdmin, override: {reason}, short: {note}, at }
 */
function buildCreateTimeline({ start, end, today, groups, items, creator, isAdmin, override, short, at }) {
    if (!text(creator, NAME_MAX)) return err(400, 'เลือก Project Owner (คนสร้างแคมเปญ) ก่อน — ใช้เป็นชื่อคนรับผิดชอบไทม์ไลน์');
    if (!isDay(start) || !isDay(end)) return err(400, 'ใส่วันเริ่มลงคลิป (KOL) และวันจบแคมเปญ');
    const codes = campaignProductCodes(groups);
    // หน้าเว็บรุ่นใหม่ส่ง product_readiness เป็น object เสมอ — ไม่มีเลย = ฟอร์มรุ่นเก่าที่เปิดค้างไว้ก่อนระบบอัปเดต (ไม่มีช่องให้กรอก)
    if (codes.length && !(items && typeof items === 'object' && !Array.isArray(items))) {
        return err(409, 'หน้าฟอร์มนี้เป็นรุ่นเก่า (เปิดค้างไว้ก่อนระบบอัปเดต) — กด F5 แล้วกดสร้างแคมเปญใหม่ ข้อมูลที่กรอกไว้จะกลับมา จากนั้นบอกความพร้อมของสินค้า', { key: 'STALE_FORM' });
    }
    const src = items && typeof items === 'object' && !Array.isArray(items) ? items : {};
    const clean = {};
    for (const code of codes) {
        const r = cleanItem(code, src[code], today);
        if (r.error) return err(400, r.error, { key: 'PRODUCT_READINESS' });
        clean[code] = { ...r.item, by_name: text(creator, NAME_MAX), at };
    }
    const anchor = readinessAnchor(today, clean);
    const earliest = earliestPost(anchor);
    let ov = null;
    if (start < earliest) {
        const reason = text(override && override.reason, REASON_MAX);
        if (!isAdmin || reason.length < REASON_MIN) {
            return err(400, `วันเริ่มลงคลิปต้องไม่ก่อน ${earliest} — ต้องให้ KOL มีเวลาอย่างน้อย 3 สัปดาห์${anchor > today ? ' นับจากวันที่ของเข้า' : ' นับจากวันสร้างแคมเปญ'}`,
                { key: 'TIMELINE_TOO_SOON', earliest });
        }
        ov = { reason, earliest };
    }
    if (end < start) return err(400, 'วันจบแคมเปญต้องไม่ก่อนวันเริ่มลงคลิป');
    // จบเร็วกว่า 1 เดือน = งานสั้น ต้องมีหมายเหตุ (ส่งหมายเหตุมาแต่วันจบไกลพอ = ไม่เก็บ)
    const minEnd = minEndDay(start);
    let sh = null;
    if (end < minEnd) {
        const note = text(short && short.note, REASON_MAX);
        if (note.length < REASON_MIN) {
            return err(400, `วันจบแคมเปญต้องห่างจากวันเริ่มลงคลิปอย่างน้อย 1 เดือน (จบได้ตั้งแต่ ${minEnd}) — งานที่ต้องจบเร็ว เช่น งานอีเว้นท์ ติ๊ก "งานสั้น" แล้วใส่หมายเหตุอย่างน้อย ${REASON_MIN} ตัวอักษร (ไม่เห็นช่องนี้ = กด F5)`,
                { key: 'TIMELINE_END_TOO_SOON', min_end: minEnd });
        }
        sh = { note, min_end: minEnd };
    }
    const timeline = { v: 1, locked_at: at, created_day: today, anchor_date: anchor, lead_days: LEAD_DAYS, original: { start, end }, changes: [] };
    if (ov) timeline.override = ov;
    if (sh) timeline.short = sh;
    const product_check = codes.length
        ? { items: clean, log: [{ at, by_name: text(creator, NAME_MAX), text: 'บอกความพร้อมตอนสร้างแคมเปญ' }] }
        : null;
    return { timeline, product_check };
}

// ชื่อคนทำรายการ: ตั้งต้น = คนสร้าง · ชื่ออื่นต้องติ๊กทำแทน (ทีมใช้บัญชีร่วม ระบบรู้ได้แค่ชื่อที่เลือก)
function actorOf(row, body) {
    const byName = text(body && body.by_name, NAME_MAX);
    if (!byName) return err(400, 'เลือกชื่อคนทำรายการ');
    const creator = text(row.creator, NAME_MAX);
    const onBehalf = !!(body && body.on_behalf);
    if (creator && byName !== creator && !onBehalf) return err(400, `เลือกชื่อคนอื่นที่ไม่ใช่คนสร้าง (${creator}) ต้องติ๊ก "ทำแทน"`);
    return { byName, onBehalf: !!(creator && byName !== creator), creator };
}

/**
 * เลื่อน / แก้ไทม์ไลน์ที่ล็อกแล้ว
 * body: { from: {start, end}, to: {start, end}, anchor_date, reason_type, reason, by_name, on_behalf, override }
 * ctx: { today, isAdmin, hasPosted, at }
 */
function applyTimelineChange(row, body, { today, isAdmin, hasPosted, at }) {
    const tl = row && row.timeline;
    if (!tl || typeof tl !== 'object') return err(409, 'ไทม์ไลน์ของแคมเปญนี้ยังไม่ได้ล็อก — แก้วันที่ในฟอร์มแก้แคมเปญได้ตามเดิม', { key: 'TIMELINE_NOT_LOCKED' });
    if (row.status === 'Completed' || row.status === 'Cancelled') return err(400, 'แคมเปญที่จบ / ยกเลิกแล้ว เลื่อนไทม์ไลน์ไม่ได้');
    const b = body || {};
    const from = b.from || {}, to = b.to || {};
    if ((from.start || null) !== (row.start_date || null) || (from.end || null) !== (row.end_date || null)) {
        return err(409, 'ไทม์ไลน์เพิ่งถูกเปลี่ยนระหว่างที่เปิดอยู่ — โหลดค่าล่าสุดแล้วลองใหม่', { key: 'TIMELINE_STALE' });
    }
    if (!isDay(to.start) || !isDay(to.end)) return err(400, 'ใส่วันลงคลิปใหม่และวันจบใหม่');
    if (to.end < to.start) return err(400, 'วันจบแคมเปญต้องไม่ก่อนวันเริ่มลงคลิป');
    if (to.start === from.start && to.end === from.end) return err(400, 'วันที่ยังเหมือนเดิม — ไม่มีอะไรให้เลื่อน');
    const reasonType = REASONS.includes(b.reason_type) ? b.reason_type : null;
    if (!reasonType) return err(400, 'เลือกเหตุผลที่เลื่อน');
    const reason = text(b.reason, REASON_MAX);
    if (reason.length < REASON_MIN) return err(400, `เขียนรายละเอียดเหตุผลอย่างน้อย ${REASON_MIN} ตัวอักษร`);
    const actor = actorOf(row, b);
    if (actor.error) return actor;
    const startChanged = to.start !== from.start;
    if (hasPosted && startChanged && !isAdmin) return err(400, 'มี KOL ลงคลิปแล้ว — เปลี่ยนได้แค่วันจบแคมเปญ (เปลี่ยนวันเริ่มต้องให้ admin)');
    const overrideReason = text(b.override && b.override.reason, REASON_MAX);
    const canOverride = isAdmin && overrideReason.length >= REASON_MIN;
    let anchor = tl.anchor_date || tl.created_day || today;
    let kind = 'extend_end';
    let ov = null;
    const isTypo = reasonType === 'typo';
    // วันที่ของเข้าตัวที่ช้าที่สุดของสินค้าที่ยังไม่พร้อม (ค่าล่าสุดในฐาน) — วันลงคลิปต้องห่างจากวันนั้นอย่างน้อย 21 วันเสมอ
    const pc = row.product_check && typeof row.product_check === 'object' ? row.product_check : {};
    const pendingEta = maxDay(...Object.values(pc.items || {}).filter(i => i && i.status === 'pending' && isDay(i.eta)).map(i => i.eta));
    if (startChanged && to.start > from.start && !isTypo) {
        kind = 'postpone';
        if (!isDay(b.anchor_date)) return err(400, 'ใส่วันเริ่มนับใหม่ (วันที่ของเข้า / วันที่พร้อมเริ่มงาน)');
        if (b.anchor_date < today) return err(400, 'วันเริ่มนับใหม่ต้องไม่ก่อนวันนี้');
        if (daysBetween(today, b.anchor_date) > MAX_AHEAD_DAYS) return err(400, 'วันเริ่มนับใหม่ไกลเกินไป');
        if (pendingEta && b.anchor_date < pendingEta && !canOverride) {
            return err(400, `วันเริ่มนับใหม่ต้องไม่ก่อนวันที่ของเข้า ${pendingEta} — ถ้าของเข้าแล้วให้อัปเดต "สินค้าพร้อมส่ง" ก่อน`,
                { key: 'TIMELINE_TOO_SOON', earliest: earliestPost(pendingEta) });
        }
        anchor = b.anchor_date;
    } else if (startChanged) {
        // ดึงเข้า / แก้วันผิด: คงวันเริ่มนับเดิม (แต่ไม่ก่อนวันที่ของเข้าที่ยังรออยู่)
        kind = to.start < from.start ? 'pull_in' : 'typo';
        if (to.start < from.start && to.start <= today && !canOverride) return err(400, 'ดึงวันลงคลิปเข้ามาได้แค่วันหลังจากวันนี้');
        anchor = maxDay(anchor, pendingEta) || anchor;
    }
    if (isTypo) kind = 'typo';
    if (startChanged) {
        const earliest = earliestPost(anchor);
        if (to.start < earliest) {
            if (!canOverride) {
                return err(400, `วันลงคลิปใหม่ต้องไม่ก่อน ${earliest} — KOL ต้องมีเวลาอย่างน้อย 3 สัปดาห์นับจาก ${anchor}`, { key: 'TIMELINE_TOO_SOON', earliest });
            }
            ov = { reason: overrideReason, earliest };
        }
    }
    const changes = Array.isArray(tl.changes) ? tl.changes : [];
    const change = {
        n: changes.length + 1, kind, at, by_name: actor.byName, on_behalf: actor.onBehalf || undefined,
        reason_type: reasonType, reason,
        from: { start: from.start || null, end: from.end || null }, to: { start: to.start, end: to.end }, anchor_date: anchor
    };
    if (ov) change.override = ov;
    const timeline = { ...tl, anchor_date: anchor, changes: [...changes, change] };
    return { data: { start_date: to.start, end_date: to.end, timeline }, change };
}

/**
 * อัปเดตความพร้อมของสินค้า (ใครก็ได้ · ตั้งต้นชื่อคนสร้าง · ชื่ออื่นติ๊กทำแทน)
 * body: { items: {CODE: {status, eta, note}}, by_name, on_behalf }
 */
function applyProductCheck(row, body, { today, at }) {
    const codes = campaignProductCodes(row.ad_groups);
    const b = body || {};
    const src = b.items && typeof b.items === 'object' && !Array.isArray(b.items) ? b.items : null;
    if (!src || !Object.keys(src).length) return err(400, 'ไม่มีสินค้าที่จะอัปเดต');
    const actor = actorOf(row, b);
    if (actor.error) return actor;
    const cur = row.product_check && typeof row.product_check === 'object' ? row.product_check : {};
    const items = { ...(cur.items || {}) };
    const lines = [];
    for (const [code, raw] of Object.entries(src)) {
        if (!codes.includes(code)) return err(400, `สินค้า ${code} ไม่ได้อยู่ในแคมเปญนี้`);
        const r = cleanItem(code, raw, today);
        if (r.error) return err(400, r.error);
        items[code] = { ...r.item, by_name: actor.byName, at };
        lines.push(r.item.status === 'ready' ? `${code} พร้อมส่งแล้ว` : `${code} ยังไม่พร้อม (คาดเข้า ${r.item.eta})`);
    }
    const log = [...(Array.isArray(cur.log) ? cur.log : []), { at, by_name: actor.byName, on_behalf: actor.onBehalf || undefined, text: lines.join(' · ') }].slice(-LOG_MAX);
    return { data: { product_check: { items, log } }, lines, actor };
}

/** แคมเปญเดิม (สร้างก่อนมีกติกา) กดล็อกเข้าระบบเอง — ไม่บังคับ 21 วัน · วันที่ 0 = วันที่สร้างจริง */
function lockLegacyTimeline(row, { at }) {
    if (row.timeline) return err(400, 'ไทม์ไลน์ของแคมเปญนี้ล็อกอยู่แล้ว');
    if (!isDay(row.start_date) || !isDay(row.end_date)) return err(400, 'ใส่วันเริ่มลงคลิปและวันจบในฟอร์มแก้แคมเปญก่อน แล้วค่อยล็อก');
    const created = dayTH(row.created_at) || row.start_date;
    return { data: { timeline: { v: 1, locked_at: at, created_day: created, anchor_date: created, lead_days: LEAD_DAYS, legacy: true, original: { start: row.start_date, end: row.end_date }, changes: [] } } };
}

/** PUT แคมเปญที่ล็อกแล้ว: แก้วันที่ / ชื่อคนสร้าง ไม่ได้ — คืนข้อความ (ค่าเท่าเดิม = ผ่าน · ไม่ส่งมา = ผ่าน) */
function lockedFieldChange(row, body) {
    if (!row || !row.timeline || !body) return null;
    const norm = v => (v === '' || v === undefined ? null : v);
    for (const k of ['start_date', 'end_date']) {
        if (body[k] !== undefined && norm(body[k]) !== norm(row[k])) {
            return 'ไทม์ไลน์ของแคมเปญนี้ถูกล็อกแล้ว — เปลี่ยนวันได้ที่ปุ่ม "เลื่อนไทม์ไลน์" ในหน้าแคมเปญ (ใส่เหตุผล) · ถ้าเปิดหน้านี้ค้างไว้ กด F5 ก่อน';
        }
    }
    if (body.creator !== undefined && norm(text(body.creator, NAME_MAX)) !== norm(row.creator)) {
        return 'ชื่อคนสร้างแคมเปญเปลี่ยนไม่ได้หลังล็อกไทม์ไลน์ · ถ้าเปิดหน้านี้ค้างไว้ กด F5 ก่อน';
    }
    return null;
}

module.exports = {
    LEAD_DAYS, MIN_END_MONTHS, REASONS, REASON_LABEL, isDay, addDays, addMonths, minEndDay, daysBetween, dayTH, campaignProductCodes, readinessAnchor, earliestPost,
    buildCreateTimeline, applyTimelineChange, applyProductCheck, lockLegacyTimeline, lockedFieldChange
};
