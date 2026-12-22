import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router';
import { AuthProvider, RequireAuth } from './auth.tsx';
import { Layout, Loading } from './components/Layout.tsx';

// Each page is its own chunk, so signing in downloads only the login screen.
const LoginPage = lazy(() => import('./pages/LoginPage.tsx'));
const DisputesPage = lazy(() => import('./pages/DisputesPage.tsx'));
const NewDisputePage = lazy(() => import('./pages/NewDisputePage.tsx'));
const DisputeDetailPage = lazy(() => import('./pages/DisputeDetailPage.tsx'));

export function AppRoutes() {
  return (
    <Suspense fallback={<Loading what="the page" />}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route
          element={
            <RequireAuth>
              <Layout />
            </RequireAuth>
          }
        >
          <Route path="/disputes" element={<DisputesPage />} />
          <Route path="/disputes/new" element={<NewDisputePage />} />
          <Route path="/disputes/:id" element={<DisputeDetailPage />} />
        </Route>
        <Route path="*" element={<Navigate to="/disputes" replace />} />
      </Routes>
    </Suspense>
  );
}

export function App() {
  return (
    <AuthProvider>
      <AppRoutes />
    </AuthProvider>
  );
}
