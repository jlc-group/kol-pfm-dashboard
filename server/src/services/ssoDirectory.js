// ===== รายชื่อพนักงานจาก JLC SSO (9 ธ.ค. 2026 · Joe: "admin ทุกคนเพิ่มคนจาก SSO ได้") =====
// ใช้ scoped key ของแอปนี้ (X-Service-App-Key) — SSO ผูก key กับ client kol-pfm-dashboard
// ทำได้แค่: ค้นพนักงานที่ยังทำงาน · อ่านคนเดียว · ให้สิทธิ์เปิดแอปนี้ (USER) · ถอนสิทธิ์แอปนี้
// SSO กันไว้เองว่า key นี้แตะสิทธิ์ SUPERUSER ไม่ได้ และแตะแอปอื่นไม่ได้
// key อยู่ใน .env (SSO_APP_ACCESS_KEY) เท่านั้น — ไม่ส่งถึงหน้าเว็บ ไม่ log

const { ssoConfig } = require('./sso');

const TIMEOUT_MS = 10000;

const directoryEnabled = () => ssoConfig().enabled && !!String(process.env.SSO_APP_ACCESS_KEY || '').trim();

function dirError(code, status) {
    const e = new Error(code);
    e.code = code;
    e.status = status;
    return e;
}

async function call(method, path, body) {
    if (!directoryEnabled()) throw dirError('SSO_DIRECTORY_DISABLED', 503);
    let res;
    try {
        res = await fetch(`${ssoConfig().baseUrl}/api/service/app-access${path}`, {
            method,
            headers: {
                'X-Service-App-Key': String(process.env.SSO_APP_ACCESS_KEY).trim(),
                ...(body ? { 'Content-Type': 'application/json' } : {})
            },
            body: body ? JSON.stringify(body) : undefined,
            signal: AbortSignal.timeout(TIMEOUT_MS)
        });
    } catch { throw dirError('SSO_UNREACHABLE', 502); }
    const json = await res.json().catch(() => null);
    if (!res.ok) {
        const code = (json && json.error && json.error.code) || `SSO_HTTP_${res.status}`;
        throw dirError(code, res.status === 404 ? 404 : res.status === 409 ? 409 : 502);
    }
    return (json && json.data) || {};
}

// คนจาก SSO → รูปที่หน้าเว็บใช้ (ไม่มีข้อมูลอื่นนอกจากนี้)
const person = u => ({
    id: u.id,
    email: String(u.email || '').toLowerCase(),
    name: u.name || '',
    employee_code: u.employeeCode || null,
    position: u.position || null,
    department: u.department || null,
    company: u.companyName || null,
    has_app_access: !!u.allowed,
    app_role: u.appAccess && u.appAccess.allowed ? u.appAccess.appRole || 'USER' : null
});

async function searchPeople(q, limit = 20) {
    const data = await call('GET', `/users/search?${new URLSearchParams({ search: q, limit: String(limit) })}`);
    return (data.users || []).filter(u => u && u.isActive !== false).map(person);
}

async function getPerson(id) {
    const data = await call('GET', `/users/${encodeURIComponent(id)}`);
    return data && data.id ? person(data) : null;
}

const grantAccess = (id, actorEmail) => call('PUT', `/users/${encodeURIComponent(id)}`,
    { note: 'เพิ่มจากหน้า Users ของ KOL Dashboard', ...(actorEmail ? { actorEmail } : {}) });

// ถอนสิทธิ์แอปนี้ · คืน { revoked } | { skipped: 'superuser' } — SSO ไม่ยอมให้ key แอปถอน SUPERUSER (ต้องถอนที่ SSO admin)
async function revokeAccess(id, actorEmail) {
    try {
        await call('DELETE', `/users/${encodeURIComponent(id)}`,
            { note: 'ปิด/ลบบัญชีในหน้า Users ของ KOL Dashboard', ...(actorEmail ? { actorEmail } : {}) });
        return { revoked: true };
    } catch (err) {
        if (err.code === 'SUPERUSER_REVOCATION_FORBIDDEN') return { skipped: 'superuser' };
        throw err;
    }
}

module.exports = { directoryEnabled, searchPeople, getPerson, grantAccess, revokeAccess };
