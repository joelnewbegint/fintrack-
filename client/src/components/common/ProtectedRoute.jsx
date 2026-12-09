import React, { useEffect } from 'react';
import { useAuth } from '../../context/AuthContext';
import Login from '../../pages/Login';

/**
 * ProtectedRoute Component
 * - Blocks unauthenticated users and displays Login screen.
 * - Enforces role-based permissions (allowedRoles: ['owner', 'loan_agent', 'emi_agent']).
 * - Redirects unauthorized roles to their designated home route safely via useEffect.
 */
export const ProtectedRoute = ({ children, allowedRoles = [] }) => {
  const { user, token, loading, isOwner, isLoanAgent, isEmiAgent, logout } = useAuth();

  const userRole = user?.role || 'client';
  const isAllowed =
    !user ||
    !token ||
    allowedRoles.length === 0 ||
    allowedRoles.includes(userRole) ||
    (allowedRoles.includes('owner') && isOwner) ||
    (allowedRoles.includes('loan_agent') && isLoanAgent) ||
    (allowedRoles.includes('emi_agent') && isEmiAgent);

  const fallbackPath = isEmiAgent ? '/emi' : '/';

  useEffect(() => {
    if (!loading && user && token && !isAllowed && typeof window !== 'undefined') {
      if (window.location.pathname !== fallbackPath) {
        window.history.replaceState({}, '', fallbackPath);
        window.dispatchEvent(new PopStateEvent('popstate'));
      }
    }
  }, [loading, user, token, isAllowed, fallbackPath]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-900">
        <div className="flex flex-col items-center space-y-3">
          <div className="w-10 h-10 border-4 border-sky-500 border-t-transparent rounded-full animate-spin" />
          <p className="text-xs font-bold text-slate-500">Checking authentication...</p>
        </div>
      </div>
    );
  }

  // Not logged in -> Show Login
  if (!user || !token) {
    return <Login />;
  }

  if (!isAllowed) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-900 p-4">
        <div className="max-w-sm w-full rounded-2xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 p-6 text-center shadow-lg space-y-4">
          <h2 className="text-base font-black text-slate-900 dark:text-white">
            Access Restricted
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-300">
            Your account role ({userRole}) does not have permission to view this section.
          </p>
          <div className="flex items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => {
                if (typeof window !== 'undefined') {
                  window.history.replaceState({}, '', fallbackPath);
                  window.dispatchEvent(new PopStateEvent('popstate'));
                }
              }}
              className="px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold transition"
            >
              Go to Home
            </button>
            <button
              type="button"
              onClick={logout}
              className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 text-xs font-bold transition"
            >
              Log Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  return children;
};

export default ProtectedRoute;
