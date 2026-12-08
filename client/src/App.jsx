import { Suspense } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import { useAuth } from './auth/AuthContext.jsx';
import { canManageCatalog, canUseMyWork } from './data/brands.js';
import ProtectedRoute from './components/ProtectedRoute.jsx';
import AgencyRoute from './components/AgencyRoute.jsx';
import Layout from './components/Layout.jsx';
import PageErrorBoundary from './components/PageErrorBoundary.jsx';
import Login from './pages/Login.jsx';
import Register from './pages/Register.jsx';
import SsoComplete from './pages/SsoComplete.jsx';
// หน้าอื่นแยกไฟล์ โหลดตอนเปิดหน้านั้นครั้งแรก — หน้าแรก/หน้าล็อกอินเปิดเร็วขึ้นบนมือถือ
// (หน้าล็อกอิน/สมัครโหลดมาพร้อมกันเลย เพราะเป็นหน้าแรกที่คนส่วนใหญ่เจอ)
import {
    AgencyPortal, Dashboard, Kols, OtherWork, InfluencerDetail, Projects, ProjectDetail,
    Budget, Report, Ads, Activity, Users, Teams, Payments, Catalog, MyWork, SystemTokens
} from './pages/lazyPages.js';

// จำกัดเฉพาะ admin — ถ้าไม่ใช่ เด้งกลับหน้าแรก
function AdminRoute({ children }) {
    const { isAdmin } = useAuth();
    return isAdmin ? children : <Navigate to="/" replace />;
}
// หน้า Products & Targets — admin + ทีม Ads (21 ต.ค. 2026 · server ตรวจซ้ำทุกการแก้)
function CatalogRoute({ children }) {
    const { user } = useAuth();
    return canManageCatalog(user) ? children : <Navigate to="/" replace />;
}
// หน้า "งานของฉัน" — ทีม Reviewer + Admin เท่านั้น (28 ต.ค. 2026) · คนอื่นเปิดลิงก์ตรงกลับหน้าแรก
function MyWorkRoute({ children }) {
    const { user } = useAuth();
    return canUseMyWork(user) ? children : <Navigate to="/" replace />;
}

export default function App() {
    return (
        // หน้าที่อยู่ในเมนูหลักมี Suspense/ตัวกันจอขาวของตัวเองใน Layout (เมนูด้านข้างไม่หายตอนโหลดหน้า)
        // ชุดนี้รับเฉพาะหน้าที่อยู่นอก Layout เช่นหน้าลิงก์เอเจนซี่
        <PageErrorBoundary full>
            <Suspense fallback={<div className="page-loading">กำลังโหลด...</div>}>
                <Routes>
                    <Route path="/login" element={<Login />} />
                    <Route path="/register" element={<Register />} />
                    <Route path="/sso/complete" element={<SsoComplete />} />
                    <Route path="/agency/:token" element={<AgencyRoute><AgencyPortal /></AgencyRoute>} />
                    <Route
                        path="/"
                        element={
                            <ProtectedRoute>
                                <Layout />
                            </ProtectedRoute>
                        }
                    >
                        <Route index element={<Dashboard />} />
                        <Route path="my-work" element={<MyWorkRoute><MyWork /></MyWorkRoute>} />
                        <Route path="kols" element={<Kols />} />
                        <Route path="hires" element={<OtherWork />} />
                        {/* เมนู "งานจัดหา" เดิม — หน้า Talent เหลือแค่ Talent Book แล้ว (1 ต.ค. 2026) ลิงก์/บุ๊กมาร์กเก่าพาไปหน้านั้น */}
                        <Route path="hire-tasks" element={<Navigate to="/hires" replace />} />
                        <Route path="influencers/:id" element={<InfluencerDetail />} />
                        <Route path="projects" element={<Projects />} />
                        <Route path="projects/:id" element={<ProjectDetail />} />
                        <Route path="budget" element={<Budget />} />
                        <Route path="reports/:id" element={<Report />} />
                        <Route path="ads" element={<Ads />} />
                        <Route path="activity" element={<AdminRoute><Activity /></AdminRoute>} />
                        <Route path="payments" element={<AdminRoute><Payments /></AdminRoute>} />
                        <Route path="users" element={<AdminRoute><Users /></AdminRoute>} />
                        <Route path="teams" element={<AdminRoute><Teams /></AdminRoute>} />
                        {/* Token ระบบ — admin ออก / เพิกถอน token ให้ระบบอื่นมาดึงข้อมูล (11 พ.ย. 2026) */}
                        <Route path="system-tokens" element={<AdminRoute><SystemTokens /></AdminRoute>} />
                        {/* Products & Targets — Admin เพิ่มสินค้า / Target เอง (7 ต.ค. 2026) */}
                        <Route path="catalog" element={<CatalogRoute><Catalog /></CatalogRoute>} />
                    </Route>
                    <Route path="*" element={<Navigate to="/" replace />} />
                </Routes>
            </Suspense>
        </PageErrorBoundary>
    );
}
