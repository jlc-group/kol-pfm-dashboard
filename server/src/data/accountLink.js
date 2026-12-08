/**
 * ชื่อ Account มาจากลิงก์เท่านั้น ตอนเพิ่มรายชื่อ KOL ใหม่ — ผู้ใช้สั่ง 8 ธ.ค. 2026
 *
 * กันพิมพ์ชื่อผิด/ไม่ตรงลิงก์ (การ์ด Dashboard นับ Account ไม่ซ้ำได้ถูก) · server บังคับซ้ำจากหน้าเว็บ
 * (หน้าเว็บที่เปิดค้างก่อน deploy ยังส่งชื่อที่พิมพ์เองมาได้)
 *   - Platform ที่มี @ชื่อ อยู่ในลิงก์โปรไฟล์ (LINK_NAME_PLATFORMS) — ชื่อ = @ชื่อ ในลิงก์เสมอ ไม่สนชื่อที่ส่งมา
 *   - Facebook ไม่อยู่ในนี้: ลิงก์มีแค่ชื่อย่อ / เลข id ไม่ใช่ชื่อเพจที่ทีมใช้ → ใช้ชื่อที่พิมพ์มาเหมือนเดิม
 *   - ใช้เฉพาะเส้นเพิ่มรายชื่อใหม่ (ทีม / เอเจนซี่ / KOL รายคนตอนสร้าง) — เส้นแก้ไขแก้ชื่อเองได้เหมือนเดิม
 * ต้องตรงกับ client/src/data/talentSocials.js (LINK_NAME_PLATFORMS / accountHandleOf / entryLinkProblem)
 */
const { detectSocial, SOCIAL_OTHER } = require('./talentSocials');

const LINK_NAME_PLATFORMS = ['TikTok', 'Instagram', 'Lemon8'];
const LINK_EXAMPLE = {
    TikTok: 'https://www.tiktok.com/@ชื่อบัญชี', Instagram: 'https://www.instagram.com/ชื่อบัญชี', Lemon8: 'https://www.lemon8-app.com/@ชื่อบัญชี'
};
const nameFromLink = platform => LINK_NAME_PLATFORMS.includes(platform);
const str = v => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');

// @ชื่อ ในลิงก์โปรไฟล์ของ Platform นั้น ('' = อ่านไม่ได้: ว่าง / ลิงก์ย่อ / ลิงก์โพสต์ IG / ลิงก์ของ Platform อื่น)
function accountHandleOf(platform, raw) {
    const det = detectSocial(str(raw));
    return det && det.platform === platform ? det.handle : '';
}

// เพิ่มรายชื่อใหม่ในแคมเปญ (ทีม / เอเจนซี่) → { name } | { error }
// Platform ที่ชื่อมาจากลิงก์: ต้องมีลิงก์ · ลิงก์ต้องเป็นของ Platform นั้น · ต้องอ่าน @ชื่อ ได้ (ลิงก์ย่อ / ลิงก์โพสต์ = ไม่รับ)
// Platform อื่น = ชื่อที่ส่งมา (ตัดช่องว่างหัวท้าย · ว่างให้ผู้เรียกตัดสินเหมือนเดิม)
function entryAccountName(platform, accountName, link) {
    if (!nameFromLink(platform)) return { name: str(accountName) };
    const s = str(link);
    if (!s) return { error: `ใส่ Link Account ของ ${platform} — ชื่อ Account ขึ้นจากลิงก์ให้เอง` };
    const det = detectSocial(s);
    if (!det || det.platform !== platform) {
        return { error: det && det.platform && det.platform !== SOCIAL_OTHER
            ? `Link Account เป็นลิงก์ของ ${det.platform} ไม่ใช่ ${platform}`
            : `Link Account ไม่ใช่ลิงก์ ${platform} — ใส่ลิงก์หน้าโปรไฟล์ เช่น ${LINK_EXAMPLE[platform]}` };
    }
    if (!det.handle) return { error: `Link Account ไม่มีชื่อบัญชี — ใส่ลิงก์หน้าโปรไฟล์ เช่น ${LINK_EXAMPLE[platform]} (ลิงก์ย่อ / ลิงก์โพสต์ใช้ไม่ได้)` };
    return { name: det.handle };
}

module.exports = { LINK_NAME_PLATFORMS, nameFromLink, accountHandleOf, entryAccountName };
