import { RiLogoutCircleRLine, RiShieldUserLine } from '@remixicon/react';
import { useEffect, useState } from 'react';
import { describeError } from '../api/errors';
import { useAuth, useCurrentUser } from '../auth/AuthProvider';
import { Badge, Banner, Button, Card } from '../components/ui';
import { Avatar } from '../layout/Brand';
import { ROLE_LABELS, ROLE_TONES } from '../layout/navigation';

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'long' });

export function ProfilePage() {
  const user = useCurrentUser();
  const { api, setUser, logoutAll } = useAuth();
  const [confirming, setConfirming] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<unknown>(null);

  // Re-read the profile from the server: role or status may have changed since sign-in.
  useEffect(() => {
    let active = true;
    api.users.me().then(
      ({ user: fresh }) => {
        if (active) setUser(fresh);
      },
      () => undefined, // keep showing the cached profile; session problems are handled globally
    );
    return () => {
      active = false;
    };
  }, [api, setUser]);

  async function signOutEverywhere() {
    setWorking(true);
    setError(null);
    try {
      await logoutAll(); // the guard then sends the user to /login with a notice
    } catch (caught) {
      setError(caught);
      setWorking(false);
    }
  }

  return (
    <div className="page-stack">
      <Card className="profile-card">
        <Avatar name={user.name} size={64} />
        <div className="profile-card__main">
          <h2 className="profile-card__name">{user.name}</h2>
          <p className="profile-card__email">{user.email}</p>
          <div className="profile-card__badges">
            <Badge tone={ROLE_TONES[user.role]} icon={RiShieldUserLine}>
              {ROLE_LABELS[user.role]}
            </Badge>
            <Badge tone={user.isActive ? 'success' : 'danger'}>
              {user.isActive ? 'Active' : 'Disabled'}
            </Badge>
          </div>
        </div>
        <dl className="profile-card__meta">
          <div>
            <dt>Member since</dt>
            <dd>{dateFormat.format(new Date(user.createdAt))}</dd>
          </div>
          <div>
            <dt>User ID</dt>
            <dd className="mono">{user.id}</dd>
          </div>
        </dl>
      </Card>

      <Card>
        <h2 className="card-title">Sessions</h2>
        <p className="card-text">
          Signing out everywhere ends your session on every device and browser, including this one.
        </p>
        {error !== null && <Banner tone="error">{describeError(error)}</Banner>}
        {confirming ? (
          <div className="confirm-row" role="group" aria-label="Confirm sign out everywhere">
            <span>Sign out on all devices?</span>
            <Button variant="danger" loading={working} onClick={() => void signOutEverywhere()}>
              Yes, sign out everywhere
            </Button>
            <Button
              variant="ghost"
              disabled={working}
              onClick={() => {
                setConfirming(false);
              }}
            >
              Cancel
            </Button>
          </div>
        ) : (
          <Button
            variant="ghost"
            icon={RiLogoutCircleRLine}
            onClick={() => {
              setConfirming(true);
            }}
          >
            Sign out of all devices
          </Button>
        )}
      </Card>
    </div>
  );
}
