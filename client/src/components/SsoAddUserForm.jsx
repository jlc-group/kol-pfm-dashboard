import { useEffect, useState } from 'react';
import { api } from '../api/client.js';
import Avatar from './Avatar.jsx';
import { BRANDS, hasBrandList } from '../data/brands.js';
import { ROLE_TEAM_NAME, memberTeams, teamForRole } from '../data/userTeams.js';

// ===== เพิ่มพนักงานจาก JLC SSO (9 ธ.ค. 2026 · admin ทุกคนทำได้) =====
// ค้นใน SSO → เลือกคน → ตั้งสิทธิ์ / ทีม / แบรนด์ → server ให้สิทธิ์เปิดแอปใน SSO + สร้างบัญชีที่ผูก SSO แล้ว (ไม่มีรหัสผ่าน)
// เอเจนซี่ยังเพิ่มด้วยชื่อผู้ใช้ + รหัสผ่าน ที่แท็บข้าง ๆ (UserForm ในหน้า Users)

export function AddUserTabs({ active, onPick }) {
    return (
        <div className="add-user-tabs" role="tablist">
            <button type="button" role="tab" aria-selected={active === 'sso'} className={active === 'sso' ? 'on' : ''} onClick={() => onPick('sso')}>
                พนักงาน (ค้นจาก JLC SSO)
            </button>
            <button type="button" role="tab" aria-selected={active === 'agency'} className={active === 'agency' ? 'on' : ''} onClick={() => onPick('agency')}>
                เอเจนซี่ (ชื่อผู้ใช้ + รหัสผ่าน)
            </button>
        </div>
    );
}

const subline = p => [p.employee_code, p.position || p.department].filter(Boolean).join(' · ');

function Person({ p }) {
    return (
        <span className="sso-result-main">
            <b>{p.name}</b>
            <span>{subline(p)}</span>
            <span className="sso-result-email">{p.email}</span>
        </span>
    );
}

export default function SsoAddUserForm({ teams, onClose, onSaved, onPickTab }) {
    const [q, setQ] = useState('');
    const [results, setResults] = useState(null);   // null = ยังไม่ค้น
    const [searching, setSearching] = useState(false);
    const [picked, setPicked] = useState(null);
    const [form, setForm] = useState({ role: 'member', team_id: '', brands: [], nickname: '' });
    const [error, setError] = useState('');
    const [saving, setSaving] = useState(false);
    const update = (k, v) => setForm(f => ({ ...f, [k]: v }));
    const memberTeamOk = memberTeams(teams).some(t => String(t.id) === String(form.team_id));

    // ค้นเองหลังหยุดพิมพ์ 0.4 วิ · ผลของคำค้นเก่าที่ตอบช้าไม่เขียนทับ
    useEffect(() => {
        const term = q.trim();
        if (term.length < 2) { setResults(null); return undefined; }
        let alive = true;
        const t = setTimeout(async () => {
            setSearching(true);
            try {
                const res = await api(`/users/sso-search?q=${encodeURIComponent(term)}`);
                if (alive) { setResults(res.data || []); setError(''); }
            } catch (err) {
                if (alive) setError(err.message);
            } finally {
                if (alive) setSearching(false);
            }
        }, 400);
        return () => { alive = false; clearTimeout(t); };
    }, [q]);

    async function submit(e) {
        e.preventDefault();
        if (!picked) return;
        setError(''); setSaving(true);
        try {
            // admin / manager ระบบจัดทีมให้ตามสิทธิ์ · member ใช้ทีมที่เลือก (เหมือนฟอร์มเพิ่มผู้ใช้เดิม)
            const teamId = form.role === 'member' ? (memberTeamOk ? Number(form.team_id) : null) : teamForRole(teams, form.role, null);
            await api('/users/from-sso', {
                method: 'POST',
                body: {
                    sso_user_id: picked.id, role: form.role, team_id: teamId,
                    brands: hasBrandList(form.role) ? form.brands : [],
                    nickname: form.nickname.replace(/\s+/g, ' ').trim()
                }
            });
            onSaved();
        } catch (err) {
            setError(err.message);
        } finally {
            setSaving(false);
        }
    }

    return (
        <div className="modal-backdrop" onClick={onClose}>
            <div className="modal" onClick={e => e.stopPropagation()}>
                <h3>เพิ่มผู้ใช้ใหม่</h3>
                <AddUserTabs active="sso" onPick={onPickTab} />
                {error && <div className="alert-error">{error}</div>}
                {!picked ? (
                    <div className="field">
                        <label htmlFor="sso-search">ค้นหาพนักงาน <span className="dash-section-sub">ชื่อ / อีเมล / รหัสพนักงาน · อย่างน้อย 2 ตัวอักษร</span></label>
                        <input id="sso-search" value={q} onChange={e => setQ(e.target.value)} autoFocus autoComplete="off"
                            placeholder="เช่น นภัสสรณ์ หรือ JLC-1030" />
                        <div className="sso-results">
                            {searching && <p className="dash-section-sub">กำลังค้นหา...</p>}
                            {!searching && results && results.length === 0 && <p className="dash-section-sub">ไม่พบใน JLC SSO</p>}
                            {!searching && results && results.map(p => (
                                <button type="button" key={p.id} className={'sso-result' + (p.kol_user ? ' taken' : '')}
                                    onClick={() => { if (!p.kol_user) { setPicked(p); setError(''); } }} disabled={!!p.kol_user}>
                                    <Avatar name={p.name} size={34} />
                                    <Person p={p} />
                                    {p.kol_user && <span className="badge-sso on">มีบัญชี KOL แล้ว · @{p.kol_user.username}</span>}
                                </button>
                            ))}
                        </div>
                    </div>
                ) : (
                    <form onSubmit={submit}>
                        <div className="sso-picked">
                            <Avatar name={picked.name} size={40} />
                            <Person p={picked} />
                            <button type="button" className="btn-ghost" onClick={() => setPicked(null)}>เปลี่ยนคน</button>
                        </div>
                        <div className="field">
                            <label htmlFor="sso-nickname">ชื่อที่แสดง <span className="dash-section-sub">ไม่บังคับ · เว้นว่าง = ใช้ชื่อจาก SSO · เช่นชื่อเล่น</span></label>
                            <input id="sso-nickname" value={form.nickname} maxLength={60} onChange={e => update('nickname', e.target.value)} />
                        </div>
                        <div className="field">
                            <label>สิทธิ์</label>
                            <select value={form.role} onChange={e => update('role', e.target.value)}>
                                <option value="member">Member — เห็นเฉพาะแบรนด์ที่กำหนด</option>
                                <option value="manager">Manager — เห็นเฉพาะแบรนด์ที่กำหนด + ตัวเลขต้นทุน</option>
                                <option value="admin">ผู้ดูแลระบบ — เห็นทุกอย่าง</option>
                            </select>
                        </div>
                        {form.role === 'member' && (
                            <div className="field">
                                <label>ทีม *</label>
                                <select value={memberTeamOk ? form.team_id : ''} onChange={e => update('team_id', e.target.value)} required>
                                    <option value="">— เลือกทีม —</option>
                                    {memberTeams(teams).map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                                </select>
                            </div>
                        )}
                        {ROLE_TEAM_NAME[form.role] && <p className="dash-section-sub">ทีม: {ROLE_TEAM_NAME[form.role]} — ระบบจัดให้ตามสิทธิ์</p>}
                        {hasBrandList(form.role) && (
                            <div className="field">
                                <label>แบรนด์ที่ดูได้ <span className="dash-section-sub">ไม่เลือกเลย = ยังไม่เห็นข้อมูลใด ๆ</span></label>
                                <div className="brand-pick">
                                    {BRANDS.map(b => (
                                        <label key={b} className={'brand-pick-item' + (form.brands.includes(b) ? ' on' : '')}>
                                            <input type="checkbox" checked={form.brands.includes(b)}
                                                onChange={() => update('brands', form.brands.includes(b) ? form.brands.filter(x => x !== b) : [...form.brands, b])} />
                                            {b}
                                        </label>
                                    ))}
                                </div>
                            </div>
                        )}
                        <p className="dash-section-sub">กดเพิ่มแล้ว ระบบให้สิทธิ์เปิด KOL ใน JLC SSO ให้ด้วย — เจ้าตัวกด "เข้าด้วย JLC SSO" ได้ทันที ไม่ต้องมีรหัสผ่าน</p>
                        <div className="modal-actions">
                            <button type="button" className="btn-ghost" onClick={onClose}>ยกเลิก</button>
                            <button type="submit" className="btn-primary" disabled={saving}>{saving ? 'กำลังเพิ่ม...' : 'เพิ่มเข้า KOL'}</button>
                        </div>
                    </form>
                )}
            </div>
        </div>
    );
}
