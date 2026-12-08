import { useEffect, useRef, useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext.jsx';
import { ssoErrorText, takeSsoReturn } from '../auth/sso.js';

/**
 * ปลายทางหลังกลับจาก JLC SSO (8 ธ.ค. 2026) — server ส่งผลมาที่ /sso/complete
 *   #token=...   เข้าสู่ระบบสำเร็จ (token อยู่หลัง # ไม่ไปอยู่ใน log ของ server)
 *   ?linked=1    ผูกบัญชีสำเร็จ
 *   ?error=code  ไม่สำเร็จ — ข้อความไทยอยู่ที่ auth/sso.js
 */
export default function SsoComplete() {
    const { loginWithToken, refreshUser, user } = useAuth();
    const navigate = useNavigate();
    const loc = useLocation();
    const [error, setError] = useState('');
    const [linked, setLinked] = useState(false);
    const ran = useRef(false);

    useEffect(() => {
        if (ran.current) return;   // StrictMode เรียก effect ซ้ำ — token ใช้ได้ครั้งเดียวพอ
        ran.current = true;
        const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
        const query = new URLSearchParams(loc.search);
        const token = hash.get('token');
        // ล้าง token ออกจากแถบที่อยู่ทันที (ไม่ค้างในประวัติเบราว์เซอร์)
        if (window.location.hash) window.history.replaceState(null, '', window.location.pathname + window.location.search);

        if (token) {
            loginWithToken(token)
                .then(u => {
                    const back = takeSsoReturn();
                    if (back) { navigate(back, { replace: true }); return; }
                    navigate('/', { replace: true });
                    return u;
                })
                .catch(e => setError(e.message || ssoErrorText('server')));
            return;
        }
        if (query.get('linked') === '1') {
            setLinked(true);
            refreshUser().catch(() => {});
            return;
        }
        setError(ssoErrorText(query.get('error')));
    }, []);   // eslint-disable-line react-hooks/exhaustive-deps

    if (linked) {
        return (
            <div className="login-screen">
                <div className="login-card">
                    <div className="login-icon">✓</div>
                    <h2>ผูกบัญชี JLC SSO แล้ว</h2>
                    <p className="login-sub">ครั้งต่อไปกด <b>เข้าด้วย JLC SSO</b> ที่หน้าเข้าสู่ระบบได้เลย<br />สิทธิ์และงานเดิมของคุณอยู่ครบ</p>
                    <button className="btn-login" onClick={() => navigate('/', { replace: true })}>ไปหน้าแรก</button>
                </div>
            </div>
        );
    }
    if (error) {
        return (
            <div className="login-screen">
                <div className="login-card">
                    <div className="login-icon">⛔</div>
                    <h2>เข้าสู่ระบบไม่สำเร็จ</h2>
                    <p className="login-sub">{error}</p>
                    {user
                        ? <button className="btn-login" onClick={() => navigate('/', { replace: true })}>กลับหน้าแรก</button>
                        : <button className="btn-login" onClick={() => navigate('/login', { replace: true })}>กลับหน้าเข้าสู่ระบบ</button>}
                </div>
            </div>
        );
    }
    return <div className="page-loading">กำลังเข้าสู่ระบบ...</div>;
}
