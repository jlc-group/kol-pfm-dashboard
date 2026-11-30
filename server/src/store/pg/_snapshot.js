/**
 * โหลดข้อมูลจาก PostgreSQL ออกมาเป็นก้อนหน้าตาเดียวกับ db.json เดิม
 *
 * ทำไมต้องมี: ส่วนคำนวณสถิติ (Dashboard / Report / Budget / Ads / Analytics) เป็นอัลกอริทึมยาว
 * และมีกฎธุรกิจละเอียดมาก (CPM, CPE, เกณฑ์คุ้มค่า, การจัดกลุ่มตาม Platform/สินค้า)
 * ถ้าเขียนใหม่เป็น SQL ทั้งหมด โอกาสคำนวณเพี้ยนโดยไม่มีใครรู้สูงมาก
 * จึงอ่านแถวจริงจาก PostgreSQL ขึ้นมาแล้วใช้ "ตรรกะเดิมชุดเดียวกัน" คำนวณต่อ
 * → ข้อมูลอยู่ในฐานข้อมูลจริง 100% แต่ผลลัพธ์ตรงกับของเดิมเป๊ะ
 *
 * ส่วนการ "เขียน" (สร้าง/แก้/ลบ) ไม่ใช้ไฟล์นี้ — ยิง SQL ตรงทีละแถวตามปกติ
 */
const { query } = require('./_base');

// แปลงแถว agency_messages กลับเป็นรูปเดิม (คอลัมน์ msg_from/by_name ชนคำสงวน SQL เลยต้องเปลี่ยนชื่อ)
function messageOut(r) {
    const m = {
        id: r.id, from: r.msg_from, by: r.by_name,
        text: r.text, image: r.image, thumb: r.thumb, at: r.at
    };
    if (r.edited_at) m.edited_at = r.edited_at;
    if (r.deleted_at) m.deleted_at = r.deleted_at;
    return m;
}

function reportOut(r) {
    return {
        id: r.id, kind: r.kind, filename: r.filename, original: r.original,
        url: r.url, size: r.size, note: r.note, uploaded_at: r.uploaded_at
    };
}

function linkOut(l, messages, reports) {
    const out = {
        token: l.token, name: l.name,
        groups: l.groups || [], products: l.products || [], platforms: l.platforms || [],
        kol_count: l.kol_count || 0,
        created_at: l.created_at
    };
    // Platform ต่อกลุ่ม (30 พ.ย. 2026) — ใส่เฉพาะลิงก์ที่ตั้งไว้ (ลิงก์เดิมรูปร่างเหมือนเดิม) · ฐานที่ยังไม่มีคอลัมน์ = ไม่มีคีย์นี้
    if (l.group_platforms && typeof l.group_platforms === 'object' && !Array.isArray(l.group_platforms)
        && Object.keys(l.group_platforms).length) out.group_platforms = l.group_platforms;
    if (l.team_read_at) out.team_read_at = l.team_read_at;
    if (l.agency_read_at) out.agency_read_at = l.agency_read_at;
    if (l.updated_at) out.updated_at = l.updated_at;
    if (messages.length) out.messages = messages;
    if (reports.length) out.reports = reports;
    return out;
}

/** ประกอบ agency_links (พร้อมข้อความ/ไฟล์รายงาน) ให้กับแคมเปญที่ระบุ */
async function loadAgencyLinks(projectIds) {
    if (!projectIds.length) return new Map();
    const links = (await query(
        `SELECT * FROM agency_links WHERE project_id = ANY($1::int[]) ORDER BY id`, [projectIds])).rows;
    if (!links.length) return new Map();

    const linkIds = links.map(l => l.id);
    const msgs = (await query(
        `SELECT * FROM agency_messages WHERE link_id = ANY($1::int[]) ORDER BY at, id`, [linkIds])).rows;
    const reps = (await query(
        `SELECT * FROM agency_reports WHERE link_id = ANY($1::int[]) ORDER BY uploaded_at, id`, [linkIds])).rows;

    const byLinkMsg = new Map(), byLinkRep = new Map();
    for (const m of msgs) {
        if (!byLinkMsg.has(m.link_id)) byLinkMsg.set(m.link_id, []);
        byLinkMsg.get(m.link_id).push(messageOut(m));
    }
    for (const r of reps) {
        if (!byLinkRep.has(r.link_id)) byLinkRep.set(r.link_id, []);
        byLinkRep.get(r.link_id).push(reportOut(r));
    }

    const byProject = new Map();
    for (const l of links) {
        if (!byProject.has(l.project_id)) byProject.set(l.project_id, []);
        byProject.get(l.project_id).push(
            linkOut(l, byLinkMsg.get(l.id) || [], byLinkRep.get(l.id) || []));
    }
    return byProject;
}

/** แคมเปญพร้อม agency_links ซ้อนอยู่ข้างใน (รูปเดียวกับที่ jsonStore เคยเก็บ) */
async function loadProjects() {
    const rows = (await query('SELECT * FROM projects ORDER BY id')).rows;
    const byProject = await loadAgencyLinks(rows.map(p => p.id));
    for (const p of rows) {
        const links = byProject.get(p.id);
        if (links) p.agency_links = links;
    }
    return rows;
}

/**
 * โหลดทุกตารางที่ส่วนคำนวณต้องใช้
 * only = ระบุเฉพาะตารางที่ต้องการ เพื่อไม่ต้องดึงทั้งฐานข้อมูลเวลาใช้แค่บางส่วน
 */
async function loadSnapshot(only) {
    const want = t => !only || only.includes(t);
    const snap = {
        teams: [], users: [], kols: [], projects: [], project_kols: [],
        submissions: [], payments: [], installments: [], pay_batches: [],
        rate_requests: [], activity_logs: [], other_projects: [], user_names: [], talents: [], talent_jobs: []
    };
    const simple = {
        teams: 'SELECT * FROM teams ORDER BY id',
        users: 'SELECT * FROM users ORDER BY id',
        kols: 'SELECT * FROM kols ORDER BY id',
        project_kols: 'SELECT * FROM project_kols ORDER BY id',
        submissions: 'SELECT * FROM submissions ORDER BY id',
        payments: 'SELECT * FROM payments ORDER BY id',
        installments: 'SELECT *, "of" AS of FROM installments ORDER BY id',
        pay_batches: 'SELECT * FROM pay_batches ORDER BY id',
        rate_requests: 'SELECT * FROM rate_requests ORDER BY id',
        // หน้างานจ้างอื่น ๆ / งานจัดหา / ตัวเลขแดงบนเมนู ใช้แค่นี้ — ไม่ต้องโหลดลิงก์/แชทเอเจนซี่ทั้งฐานแบบ projects
        other_projects: "SELECT id, name, brand, status, owner, creator, start_date, end_date, campaign_type, hire_items, created_at, updated_at FROM projects WHERE campaign_type = 'other' ORDER BY id",
        // แค่ชื่อที่ใช้โชว์ (ไม่มีรหัสผ่าน/สิทธิ์) — หน้า Talent ใช้บอกว่า "ใครขอ" ไม่ต้องลาก users ทั้งแถวที่มี password_hash ออกมา
        user_names: 'SELECT id, username, full_name, nickname FROM users ORDER BY id',
        activity_logs: 'SELECT * FROM activity_logs ORDER BY id',
        // คนที่เพิ่มเข้า Talent Book เอง (hires.book)
        talents: 'SELECT * FROM talents ORDER BY id',
        // งานที่จ้างของคนใน Talent Book — การ์ดใช้แค่นับจำนวน / แบรนด์ (ค่าตัว/หมายเหตุอยู่ในหน้ารายละเอียดของคนนั้น)
        talent_jobs: 'SELECT id, talent_id, brand FROM talent_jobs ORDER BY id'
    };
    // ตารางที่มาทีหลัง — โค้ดขึ้น production ก่อนรัน setup-db ต้องไม่ทำให้แท็บ Talent Book พังทั้งแท็บ (42P01 = ยังไม่มีตาราง)
    const LATE_TABLES = ['talents', 'talent_jobs'];
    const jobs = [];
    if (want('projects')) jobs.push(loadProjects().then(r => { snap.projects = r; }));
    for (const [k, q] of Object.entries(simple)) {
        if (!want(k)) continue;
        const job = query(q).then(r => { snap[k] = r.rows; });
        jobs.push(LATE_TABLES.includes(k) ? job.catch(e => { if (e && e.code === '42P01') snap[k] = []; else throw e; }) : job);
    }
    await Promise.all(jobs);
    return snap;
}

module.exports = { loadSnapshot, loadProjects, loadAgencyLinks, messageOut, reportOut, linkOut };
