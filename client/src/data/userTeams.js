// ทีม = สังกัด ไม่ใช่สิทธิ์ (roles.js ตัดสินว่าใครเห็นอะไรจาก role อย่างเดียว ไม่ได้ดูทีม)
// ค่าตั้งต้นตอนเพิ่มผู้ใช้: admin → ทีม Admin · manager → ทีม Manager · member ต้องเลือกเอง (KOL / Ads)
// เปลี่ยนทีมทีหลังได้ที่ฟอร์มแก้ไข เช่น Manager ที่ทำงานทีม Ads · agency ไม่มีทีม เพราะไม่เข้า dashboard
// คนที่ใช้ dashboard ต้องมีทีมเสมอ — server ไม่ให้สร้างแคมเปญถ้าไม่มีทีม (routes/projects.js:104)
// ใช้ร่วม: หน้า Users (UserForm) + เพิ่มพนักงานจาก JLC SSO (SsoAddUserForm)
export const ROLE_TEAM_NAME = { admin: 'Admin', manager: 'Manager' };
export const teamIdByName = (teams, name) => {
    const t = teams.find(x => x.name === name);
    return t ? t.id : null;
};
// ทีมที่ member เลือกได้ = ทุกทีมที่ไม่ได้จองไว้ให้สิทธิ์ admin/manager (ตอนนี้คือ Reviewer, Ads)
export const memberTeams = teams => teams.filter(t => !Object.values(ROLE_TEAM_NAME).includes(t.name));
// ทีมที่ควรได้ตามสิทธิ์ — member คงทีมเดิมไว้ถ้าเป็นทีมที่เลือกได้ ไม่งั้นคืน null (ต้องให้คนเลือก)
export const teamForRole = (teams, role, currentTeamId) => {
    if (role === 'agency') return null;
    if (ROLE_TEAM_NAME[role]) return teamIdByName(teams, ROLE_TEAM_NAME[role]);
    return memberTeams(teams).some(t => t.id === currentTeamId) ? currentTeamId : null;
};
