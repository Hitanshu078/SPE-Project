import { RiTeamLine, RiUser3Line, type RemixiconComponentType } from '@remixicon/react';
import type { Role } from '@yoursarthi/contracts';
import type { Tone } from '../components/ui';

export interface NavItem {
  to: string;
  label: string;
  icon: RemixiconComponentType;
  /** Roles that see this item. Omitted = every signed-in user. */
  roles?: Role[];
}

export interface NavSection {
  label: string;
  items: NavItem[];
}

/**
 * Sidebar structure. Hiding an item is only cosmetic: the matching API routes enforce roles
 * on the server, so a user who types the URL still gets 403 for data they may not see.
 */
export const NAVIGATION: NavSection[] = [
  {
    label: 'Account',
    items: [{ to: '/', label: 'My profile', icon: RiUser3Line }],
  },
  {
    label: 'Administration',
    items: [{ to: '/admin/users', label: 'Users', icon: RiTeamLine, roles: ['ADMIN'] }],
  },
];

export function navigationFor(role: Role): NavSection[] {
  return NAVIGATION.map((section) => ({
    ...section,
    items: section.items.filter((item) => !item.roles || item.roles.includes(role)),
  })).filter((section) => section.items.length > 0);
}

export const ROLE_LABELS: Record<Role, string> = {
  ADMIN: 'Administrator',
  FACULTY: 'Faculty',
  STUDENT: 'Student',
};

export const ROLE_TONES: Record<Role, Tone> = {
  ADMIN: 'accent',
  FACULTY: 'success',
  STUDENT: 'warning',
};
