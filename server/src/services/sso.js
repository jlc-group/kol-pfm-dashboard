// ===== JLC SSO (8 ธ.ค. 2026 · Joe สั่ง "พนักงานเข้าด้วย SSO · เอเจนซี่ใช้รหัสผ่านเหมือนเดิม") =====
// OAuth2 authorization code กับ https://sso.jlcgroup.co — SSO ยืนยันตัวตนอย่างเดียว
// สิทธิ์ (role / แบรนด์ / ทีม / ลิงก์เอเจนซี่) ยังเก็บและตัดสินในตาราง users ของ KOL เหมือนเดิม
// client secret อยู่ใน .env เท่านั้น — เรียก token / userinfo จาก server เสมอ ไม่ส่งถึงหน้าเว็บ
// อ่านค่า env ทุกครั้งที่เรียก (ไม่ cache ตอนโหลดไฟล์) — เทสต์ตั้งค่าเองได้ และแก้ .env แล้ว restart ก็พอ

const TIMEOUT_MS = 10000;

function ssoConfig() {
    const baseUrl = String(process.env.SSO_BASE_URL || '').trim().replace(/\/+$/, '');
    const clientId = String(process.env.SSO_CLIENT_ID || '').trim();
    const clientSecret = String(process.env.SSO_CLIENT_SECRET || '').trim();
    const redirectUri = String(process.env.SSO_REDIRECT_URI || '').trim();
    return { baseUrl, clientId, clientSecret, redirectUri, enabled: !!(baseUrl && clientId && clientSecret && redirectUri) };
}

// all = รหัสผ่านใช้ได้ทุกบทบาท (ช่วงผูกบัญชี) · agency_only = รหัสผ่านใช้ได้เฉพาะเอเจนซี่
// ตั้งค่า SSO ไม่ครบ = all เสมอ — กันล็อกทุกคนออกจากระบบเพราะ .env ขาด
function passwordMode() {
    const mode = String(process.env.AUTH_PASSWORD_MODE || '').trim().toLowerCase();
    return mode === 'agency_only' && ssoConfig().enabled ? 'agency_only' : 'all';
}

// บทบาทนี้ล็อกอินด้วยรหัสผ่านได้ไหม (ตามโหมดตอนนี้)
const passwordAllowedFor = role => passwordMode() === 'all' || role === 'agency';

function authorizeUrl(state) {
    const c = ssoConfig();
    const q = new URLSearchParams({ response_type: 'code', client_id: c.clientId, redirect_uri: c.redirectUri, state });
    return `${c.baseUrl}/oauth/authorize?${q}`;
}

function ssoError(code) {
    const e = new Error(code);
    e.code = code;
    return e;
}

async function exchangeCode(code) {
    const c = ssoConfig();
    let res;
    try {
        res = await fetch(`${c.baseUrl}/oauth/token`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                grant_type: 'authorization_code', client_id: c.clientId, client_secret: c.clientSecret,
                code, redirect_uri: c.redirectUri
            }),
            signal: AbortSignal.timeout(TIMEOUT_MS)
        });
    } catch { throw ssoError('SSO_UNREACHABLE'); }
    // code ผิด / หมดอายุ / ใช้ซ้ำ = 4xx — ไม่ log เนื้อคำตอบ (อาจมีรายละเอียด client)
    if (!res.ok) throw ssoError(res.status >= 500 ? 'SSO_UNREACHABLE' : 'SSO_CODE');
    const json = await res.json().catch(() => null);
    if (!json || !json.access_token) throw ssoError('SSO_CODE');
    return json.access_token;
}

// คืนข้อมูลผู้ใช้ · null = ไม่มีสิทธิ์เปิดแอปนี้ใน SSO / บัญชีถูกปิด (SSO ตอบ 401/403/404)
async function fetchUserinfo(accessToken) {
    const c = ssoConfig();
    let res;
    try {
        res = await fetch(`${c.baseUrl}/oauth/userinfo`, {
            headers: { Authorization: `Bearer ${accessToken}` },
            signal: AbortSignal.timeout(TIMEOUT_MS)
        });
    } catch { throw ssoError('SSO_UNREACHABLE'); }
    if (res.status === 401 || res.status === 403 || res.status === 404) return null;
    if (!res.ok) throw ssoError('SSO_UNREACHABLE');
    const info = await res.json().catch(() => null);
    if (!info || typeof info.sub !== 'string' || !info.sub || info.is_active !== true) return null;
    return {
        sub: info.sub,
        email: typeof info.email === 'string' ? info.email.trim().toLowerCase() : null,
        name: typeof info.name === 'string' ? info.name.trim() : null,
        // บทบาทในแอปนี้ที่ตั้งใน SSO admin — SUPERUSER = admin ของ KOL (ดู routes/sso.js)
        superuser: String(info.app_role || info.appRole || '').toUpperCase() === 'SUPERUSER'
    };
}

module.exports = { ssoConfig, passwordMode, passwordAllowedFor, authorizeUrl, exchangeCode, fetchUserinfo };
