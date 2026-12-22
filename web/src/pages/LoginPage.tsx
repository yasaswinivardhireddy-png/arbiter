import { useState, type FormEvent } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router';
import { useAuth } from '../auth.tsx';

const DEMO = [
  { email: 'ana@buyer.test', who: 'Buyer' },
  { email: 'ops@lumen.test', who: 'Merchant' },
  { email: 'kim@arbiter.test', who: 'Dispute agent' },
];

export default function LoginPage() {
  const { session, signIn } = useAuth();
  const navigate = useNavigate();
  const from = (useLocation().state as { from?: string } | null)?.from ?? '/disputes';
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (session) return <Navigate to={from} replace />;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await signIn(email, password);
      navigate(from, { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign in failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login">
      <form className="card" onSubmit={submit} aria-labelledby="login-h">
        <h1 id="login-h">Arbiter</h1>
        <p className="muted">Payment dispute resolution</p>
        <label>
          Email
          <input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </label>
        <label>
          Password
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </label>
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <button type="submit" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
        <div className="demo">
          <span className="muted small">Demo accounts (password from DEMO_PASSWORD):</span>
          {DEMO.map((d) => (
            <button key={d.email} type="button" className="link" onClick={() => setEmail(d.email)}>
              {d.who}
            </button>
          ))}
        </div>
      </form>
    </div>
  );
}
