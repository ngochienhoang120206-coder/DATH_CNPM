import React, { Suspense, lazy } from 'react';
import { BrowserRouter, Routes, Route, Navigate, Link, useLocation } from 'react-router-dom';
import { useAuth } from './context/AuthContext';
import AuthPage from './pages/auth/AuthPage';
import AuthScreens from './pages/auth/AuthScreens';
import CourseCatalogPage from './pages/courses/CourseCatalogPage';
import CourseDetailPage from './pages/courses/CourseDetailPage';

// Lazy-load heavy modules (Monaco Editor, Fabric.js, Yjs, Dashboard tables) to keep initial load <= 3s
const InstructorDashboardPage = lazy(() => import('./pages/courses/InstructorDashboardPage'));
const LearningWorkspacePage = lazy(() => import('./pages/workspace/LearningWorkspacePage'));
const AssessmentPage = lazy(() => import('./pages/assessments/AssessmentPage'));
const AdminDashboardPage = lazy(() => import('./pages/admin/AdminDashboardPage'));
const RoomLayout = lazy(() => import('./components/classroom/RoomLayout'));

function PageLoader() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50 text-slate-600">
      <div className="text-center space-y-2">
        <div className="w-8 h-8 border-4 border-slate-300 border-t-slate-800 rounded-full animate-spin mx-auto" />
        <p className="text-sm font-medium">Loading...</p>
      </div>
    </div>
  );
}

function ProtectedRoute({ children, allowedRoles }) {
  const { user, loading } = useAuth() || {};
  const location = useLocation();

  if (loading) {
    return <PageLoader />;
  }

  if (!user) {
    return (
      <Navigate
        to="/login"
        replace
        state={{ from: `${location.pathname}${location.search}` }}
      />
    );
  }

  if (Array.isArray(allowedRoles) && allowedRoles.length > 0 && !allowedRoles.includes(user.role)) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 px-4">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-xl p-6 text-center shadow-sm">
          <p className="text-xs font-bold uppercase tracking-wider text-rose-600 mb-2">
            403 Forbidden
          </p>
          <h1 className="text-xl font-bold text-slate-900 mb-2">Access Denied</h1>
          <p className="text-sm text-slate-600 mb-5">
            Your account role ({user.role}) does not have permission to access this page.
          </p>
          <Link
            to="/"
            className="inline-flex items-center justify-center px-4 py-2 rounded-lg bg-slate-900 text-white text-sm font-medium hover:bg-slate-800"
          >
            Back to Course Catalog
          </Link>
        </div>
      </div>
    );
  }

  return children;
}

export default function App() {
  return (
    <BrowserRouter>
      <Suspense fallback={<PageLoader />}>
        <Routes>
          {/* Public routes */}
          <Route path="/" element={<CourseCatalogPage />} />
          <Route path="/courses/:courseId" element={<CourseDetailPage />} />
          <Route path="/login" element={<AuthPage />} />
          <Route path="/register" element={<AuthScreens key="register" mode="register" />} />
          <Route path="/forgot-password" element={<AuthScreens key="forgot" mode="forgot" />} />
          <Route path="/reset-password" element={<AuthScreens key="reset" mode="reset" />} />

          {/* Authenticated routes */}
          <Route
            path="/profile"
            element={
              <ProtectedRoute>
                <AuthScreens key="profile" mode="profile" />
              </ProtectedRoute>
            }
          />
          <Route
            path="/workspace/:courseId"
            element={
              <ProtectedRoute>
                <LearningWorkspacePage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/learn/:courseId"
            element={
              <ProtectedRoute>
                <LearningWorkspacePage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/assessments"
            element={
              <ProtectedRoute>
                <AssessmentPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/assessments/:id"
            element={
              <ProtectedRoute>
                <AssessmentPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/courses/:courseId/assessments"
            element={
              <ProtectedRoute>
                <AssessmentPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/room/:courseId"
            element={
              <ProtectedRoute>
                <RoomLayout />
              </ProtectedRoute>
            }
          />
          <Route
            path="/room"
            element={
              <ProtectedRoute>
                <RoomLayout />
              </ProtectedRoute>
            }
          />

          {/* Role-restricted dashboards */}
          <Route
            path="/instructor"
            element={
              <ProtectedRoute allowedRoles={['instructor', 'admin']}>
                <InstructorDashboardPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin"
            element={
              <ProtectedRoute allowedRoles={['admin']}>
                <AdminDashboardPage />
              </ProtectedRoute>
            }
          />

          {/* Fallback route */}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </BrowserRouter>
  );
}