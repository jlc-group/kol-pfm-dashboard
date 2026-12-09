const store = require('../store');
const { cleanUsername, usernameTaken } = require('./userNames');

// ===== สร้างบัญชี KOL ของคนจาก JLC SSO (ใช้ร่วม: ล็อกอิน SSO ครั้งแรก · admin เพิ่มจากหน้า Users) =====
// username = อีเมลส่วนหน้า @ (ชนกันเติม -2, -3 …) · ไม่มีอีเมล = sso-<sub 8 ตัว> · ไม่มีรหัสผ่าน (password_hash = NULL)

function usernameBase(info) {
    const local = String(info.email || '').split('@')[0].replace(/[^A-Za-z0-9._-]/g, '');
    const base = local.length >= 3 ? local : `sso-${String(info.sub).replace(/[^A-Za-z0-9]/g, '').slice(0, 8)}`;
    return base.slice(0, 34);
}

// info = { sub, email, name } · fields = { role, status, brands, team_id, nickname }
// sub นี้มีบัญชีอยู่แล้ว (สร้างซ้อนกันพอดี) → คืนแถวเดิมพร้อม existed: true — ผู้เรียกตัดสินเองว่าใช้ต่อหรือแจ้ง 409
async function createSsoUser(info, fields) {
    const users = await store.users.listWithTeam();
    const base = usernameBase(info);
    for (let i = 1; i <= 50; i++) {
        const u = cleanUsername(i === 1 ? base : `${base}-${i}`);
        if (u.error || usernameTaken(users, null, u.value)) continue;
        try {
            return await store.users.create({
                username: u.value, password_hash: null, full_name: info.name || null,
                nickname: fields.nickname || null, role: fields.role || 'member',
                brands: fields.brands || [], agency_tokens: [], status: fields.status || 'pending',
                team_id: fields.team_id || null, sso_id: info.sub, sso_email: info.email
            });
        } catch (err) {
            if (err.code !== '23505') throw err;
            const again = await store.users.findBySsoId(info.sub);
            if (again) return { ...again, existed: true };
        }
    }
    throw new Error('Could not allocate username for SSO user');
}

module.exports = { usernameBase, createSsoUser };
