import { NavLink, Outlet, useNavigate } from 'react-router';
import { useAuth, useSession } from '../auth.tsx';

export function Layout() {
  const { user } = useSession();
  const { signOut } = useAuth();
  const navigate = useNavigate();
  return (
    <div className="shell">
      <header className="topbar">
        <NavLink to="/disputes" className="brand">
          Arbiter
        </NavLink>
        <nav aria-label="Main">
          <NavLink to="/disputes" end>
            Disputes
          </NavLink>
          {user.role === 'BUYER' && <NavLink to="/disputes/new">Open a dispute</NavLink>}
        </nav>
        <div className="who">
          <span>
            {user.name} <span className={`role role-${user.role.toLowerCase()}`}>{user.role.toLowerCase()}</span>
          </span>
          <button
            type="button"
            className="link"
            onClick={() => {
              signOut();
              navigate('/login');
            }}
          >
            Sign out
          </button>
        </div>
      </header>
      <main>
        <Outlet />
      </main>
    </div>
  );
}

export function Loading({ what }: { what: string }) {
  return (
    <p className="muted" role="status">
      Loading {what}…
    </p>
  );
}

export function ErrorNote({ error, retry }: { error: Error; retry?: () => void }) {
  return (
    <div className="error" role="alert">
      {error.message}
      {retry && (
        <button type="button" className="link" onClick={retry}>
          Try again
        </button>
      )}
    </div>
  );
}
