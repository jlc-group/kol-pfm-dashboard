import { useState } from 'react';
import { useNavigate, useLocation, Link } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext.jsx';
import { useSsoConfig, startSsoLogin } from '../auth/sso.js';
import PasswordInput from '../components/PasswordInput.jsx';

// หน้าเข้าสู่ระบบ — พนักงานเข้าด้วย JLC SSO · เอเจนซี่ใช้ชื่อผู้ใช้ + รหัสผ่านเหมือนเดิม (8 ธ.ค. 2026)
// password_mode = all (ช่วงผูกบัญชี): โชว์ทั้งปุ่ม SSO และฟอร์มรหัสผ่าน
// password_mode = agency_only: ฟอร์มรหัสผ่านพับไว้ใต้ "สำหรับเอเจนซี่" · ซ่อนลิงก์สมัคร (คนใหม่เข้า SSO แล้วรออนุมัติ)
export default function Login() {
    const { login } = useAuth();
    const navigate = useNavigate();
    const loc = useLocation();
    const sso = useSsoConfig();
    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [error, setError] = useState(loc.state && loc.state.ssoError ? loc.state.ssoError : '');
    const [loading, setLoading] = useState(false);
    const [showAgency, setShowAgency] = useState(false);

    const from = loc.state && loc.state.from;
    const ssoOn = !!(sso && sso.enabled);
    const agencyOnly = ssoOn && sso.password_mode === 'agency_only';
    const showForm = !agencyOnly || showAgency;

    async function handleSubmit(e) {
        e.preventDefault();
        setError('');
        setLoading(true);
        try {
            const u = await login(username.trim(), password);
            // มาจากลิงก์งานที่กดไว้ก่อนล็อกอิน -> พากลับไปที่เดิม
            if (from) { navigate(from, { replace: true }); return; }
            // บัญชีเอเจนซี่ไม่มีอะไรให้ดูใน dashboard -> เข้าลิงก์งานของตัวเองเลย
            if (u && u.role === 'agency') {
                const tk = (u.agency_tokens || [])[0];
                navigate(tk ? `/agency/${tk}` : '/', { replace: true });
                return;
            }
            navigate('/');
        } catch (err) {
            setError(err.message || 'เข้าสู่ระบบไม่สำเร็จ');
        } finally {
            setLoading(false);
        }
    }

    return (
        <div className="login-screen">
            <div className="login-card">
                <div className="login-icon">👥</div>
                <h2>KOL Dashboard</h2>
                <p className="login-sub">เข้าสู่ระบบเพื่อจัดการ KOL และ Project</p>

                {error && (
                    <div className="login-error">
                        <span>⛔ {error}</span>
                    </div>
                )}

                {ssoOn && (
                    <>
                        <button type="button" className="btn-login" onClick={() => startSsoLogin(from)}>
                            เข้าด้วย JLC SSO
                        </button>
                        <p className="login-sso-note">พนักงานใช้บัญชี JLC (อีเมลบริษัท / Google / LINE ที่ผูกไว้)</p>
                    </>
                )}

                {ssoOn && agencyOnly && !showAgency && (
                    <button type="button" className="login-agency-toggle" onClick={() => setShowAgency(true)}>
                        สำหรับเอเจนซี่: เข้าด้วยชื่อผู้ใช้และรหัสผ่าน
                    </button>
                )}

                {ssoOn && showForm && (
                    <div className="login-divider"><span>{agencyOnly ? 'สำหรับเอเจนซี่' : 'หรือใช้ชื่อผู้ใช้และรหัสผ่านเดิม'}</span></div>
                )}

                {showForm && (
                    <form onSubmit={handleSubmit}>
                        <div className="field">
                            <label>Username</label>
                            <input
                                type="text"
                                value={username}
                                onChange={e => setUsername(e.target.value)}
                                placeholder="กรอก Username"
                                autoComplete="username"
                                required
                            />
                        </div>
                        <div className="field">
                            <label>Password</label>
                            <PasswordInput
                                value={password}
                                onChange={e => setPassword(e.target.value)}
                                placeholder="กรอก Password"
                                autoComplete="current-password"
                                required
                            />
                        </div>
                        <button type="submit" className={ssoOn ? 'btn-login ghost' : 'btn-login'} disabled={loading}>
                            {loading ? 'กำลังเข้าสู่ระบบ...' : '➜ เข้าสู่ระบบ'}
                        </button>
                    </form>
                )}

                {!agencyOnly && (
                    <div className="login-hint">
                        ยังไม่มีบัญชี? {ssoOn
                            ? <>กด <b>เข้าด้วย JLC SSO</b> แล้วรอผู้ดูแลอนุมัติ</>
                            : <Link to="/register">ขอสิทธิ์เข้าใช้งาน</Link>}
                    </div>
                )}
                {agencyOnly && (
                    <div className="login-hint">ยังไม่มีบัญชี? กด <b>เข้าด้วย JLC SSO</b> แล้วรอผู้ดูแลอนุมัติ</div>
                )}
            </div>
        </div>
    );
}
