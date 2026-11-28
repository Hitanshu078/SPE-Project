import { RiLockLine, RiLoginCircleLine, RiLogoutBoxRLine, RiMailLine } from '@remixicon/react';
import { Role } from '@yoursarthi/contracts';
import { useState } from 'react';
import { Badge, Banner, Button, Card, TextField } from './components/ui';

const ROLE_TONES = { ADMIN: 'accent', FACULTY: 'success', STUDENT: 'warning' } as const;

/**
 * F0 placeholder: a preview of the design kit. Replaced by the router and real pages in F2.
 * The role badges come from @yoursarthi/contracts, which proves the shared package resolves
 * in dev, tests and the production build.
 */
export function App() {
  const [busy, setBusy] = useState(false);

  return (
    <main style={{ maxWidth: 560, margin: '48px auto', padding: '0 20px' }}>
      <header style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 24 }}>
        <img src="/favicon.svg" alt="" width={40} height={40} />
        <div>
          <h1 style={{ fontSize: 'var(--text-xl)', fontWeight: 800, letterSpacing: '-0.02em' }}>
            YourSarthi
          </h1>
          <p style={{ color: 'var(--text-muted)' }}>Frontend scaffold: design kit preview</p>
        </div>
      </header>

      <Card style={{ display: 'grid', gap: 16 }}>
        <Banner tone="info">
          Pages arrive in milestone F2. This screen only previews components.
        </Banner>

        <div style={{ display: 'flex', gap: 8 }} role="group" aria-label="Roles">
          {Object.values(Role).map((role) => (
            <Badge key={role} tone={ROLE_TONES[role]}>
              {role}
            </Badge>
          ))}
        </div>

        <TextField
          label="Email address"
          icon={RiMailLine}
          type="email"
          placeholder="you@example.com"
        />
        <TextField label="Password" icon={RiLockLine} type="password" placeholder="••••••••" />

        <div style={{ display: 'flex', gap: 8 }}>
          <Button
            variant="primary"
            icon={RiLoginCircleLine}
            loading={busy}
            onClick={() => {
              setBusy(true);
              setTimeout(() => {
                setBusy(false);
              }, 1200);
            }}
          >
            {busy ? 'Signing in…' : 'Sign in'}
          </Button>
          <Button variant="ghost">Cancel</Button>
          <Button variant="danger" icon={RiLogoutBoxRLine}>
            Sign out
          </Button>
        </div>
      </Card>
    </main>
  );
}
