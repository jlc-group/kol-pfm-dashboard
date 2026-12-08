import { useEffect, useState } from 'react';
import { api } from '../api/client.js';

// ===== JLC SSO ฝั่งหน้าเว็บ (8 ธ.ค. 2026) =====
// password_mode: all = รหัสผ่านใช้ได้ทุกคน (ช่วงผูกบัญชี) · agency_only = รหัสผ่านเฉพาะเอเจนซี่ พนักงานเข้าด้วย SSO
// server เป็นคนตัดสินจริง (routes/auth.js) — ค่านี้ใช้แค่เลือกว่าจะโชว์ปุ่ม / ฟอร์มอะไร

const FALLBACK = { enabled: false, password_mode: 'all' };
let cached = null;
let pending = null;

export function loadSsoConfig() {
    if (cached) return Promise.resolve(cached);
    if (!pending) {
        pending = api('/auth/sso/config')
            .then(res => { cached = { ...FALLBACK, ...(res && res.data) }; return cached; })
            .catch(() => FALLBACK)   // โหลดไม่ได้ = โชว์ฟอร์มรหัสผ่านแบบเดิม (ไม่ cache — ครั้งหน้าลองใหม่)
            .finally(() => { pending = null; });
    }
    return pending;
}

export function useSsoConfig() {
    const [cfg, setCfg] = useState(cached);
    useEffect(() => {
        let alive = true;
        if (!cached) loadSsoConfig().then(c => { if (alive) setCfg(c); });
        return () => { alive = false; };
    }, []);
    return cfg;   // null = ยังโหลดไม่เสร็จ
}

// พนักงานในโหมด agency_only ไม่มีรหัสผ่านให้ใช้ (ซ่อนปุ่มเปลี่ยนรหัส / ช่องชื่อล็อกอิน)
// บัญชีที่เกิดจาก SSO ไม่มีรหัสผ่านเลย (has_password = false จาก /auth/me)
export const usesSsoOnly = (cfg, user) => !!user && (user.has_password === false
    || (!!cfg && cfg.password_mode === 'agency_only' && user.role !== 'agency'));

// ไปหน้า JLC SSO — จำหน้าที่จะกลับไปไว้ก่อน (ลิงก์งานที่กดก่อนล็อกอิน)
const RETURN_KEY = 'kolv2_sso_return';
export function startSsoLogin(from) {
    try { if (from) sessionStorage.setItem(RETURN_KEY, from); else sessionStorage.removeItem(RETURN_KEY); } catch { /* ignore */ }
    window.location.assign('/api/auth/sso/start');
}
export function takeSsoReturn() {
    try {
        const v = sessionStorage.getItem(RETURN_KEY);
        sessionStorage.removeItem(RETURN_KEY);
        // กลับได้เฉพาะ path ในเว็บนี้ — กันลิงก์พาออกไปเว็บอื่น
        return v && v.startsWith('/') && !v.startsWith('//') ? v : null;
    } catch { return null; }
}

// ผูกบัญชีที่ล็อกอินด้วยรหัสผ่านอยู่ เข้ากับ JLC SSO
export async function startSsoLink() {
    const res = await api('/auth/sso/link-start', { method: 'POST' });
    window.location.assign(res.url);
}

export const SSO_ERRORS = {
    cancelled: 'ยกเลิกการเข้าสู่ระบบด้วย JLC SSO',
    state: 'ลิงก์เข้าสู่ระบบหมดอายุหรือไม่ถูกต้อง — ลองกดใหม่อีกครั้ง',
    no_access: 'บัญชี JLC ของคุณยังไม่ได้รับสิทธิ์เข้าระบบ KOL Dashboard — ติดต่อผู้ดูแลระบบ',
    account_disabled: 'บัญชีนี้ถูกปิดการใช้งาน — ติดต่อผู้ดูแลระบบ',
    agency_password: 'บัญชีเอเจนซี่เข้าด้วยชื่อผู้ใช้และรหัสผ่านเหมือนเดิม',
    already_linked: 'บัญชี JLC นี้ผูกกับผู้ใช้อื่นในระบบแล้ว — ติดต่อผู้ดูแลระบบ',
    has_other: 'บัญชีนี้ผูกกับบัญชี JLC อื่นอยู่แล้ว — ติดต่อผู้ดูแลระบบ',
    link_denied: 'ผูกบัญชีไม่ได้ — ลองล็อกอินใหม่แล้วกดผูกอีกครั้ง',
    disabled: 'ยังไม่ได้เปิดใช้ JLC SSO',
    sso_unreachable: 'ติดต่อ JLC SSO ไม่ได้ในตอนนี้ — ลองใหม่อีกครั้งในอีกสักครู่',
    server: 'เกิดข้อผิดพลาดระหว่างเข้าสู่ระบบ — ลองใหม่อีกครั้ง'
};
export const ssoErrorText = code => SSO_ERRORS[code] || SSO_ERRORS.server;
