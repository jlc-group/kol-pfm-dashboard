import { useState } from 'react';
import { useAuth } from '../auth/AuthContext.jsx';
import { useSsoConfig, startSsoLink } from '../auth/sso.js';

// แถบเตือนผูกบัญชี JLC SSO (8 ธ.ค. 2026) — เฉพาะพนักงานที่ยังล็อกอินด้วยรหัสผ่านและยังไม่ผูก
// ผูกแล้ว users.id เดิมไม่เปลี่ยน: สิทธิ์ แบรนด์ ทีม งานที่ตรวจ ประวัติ อยู่ครบ
// เอเจนซี่ไม่ต้องผูก (ใช้รหัสผ่านเหมือนเดิม)
export default function SsoLinkBanner() {
    const { user } = useAuth();
    const sso = useSsoConfig();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    if (!sso || !sso.enabled || !user || user.role === 'agency' || user.sso_linked) return null;

    async function link() {
        setBusy(true);
        setError('');
        try { await startSsoLink(); }
        catch (e) { setError(e.message || 'เริ่มผูกบัญชีไม่ได้'); setBusy(false); }
    }

    return (
        <div className="sso-link-banner" role="status">
            <div>
                <b>ผูกบัญชี JLC SSO</b> — เร็ว ๆ นี้พนักงานจะเข้าระบบด้วย JLC SSO เท่านั้น
                กดผูกครั้งเดียว สิทธิ์และงานเดิมของคุณอยู่ครบ
                {error && <div className="sso-link-error">⛔ {error}</div>}
            </div>
            <button type="button" className="btn-primary" onClick={link} disabled={busy}>
                {busy ? 'กำลังไปที่ JLC SSO...' : 'ผูกบัญชี JLC SSO'}
            </button>
        </div>
    );
}
