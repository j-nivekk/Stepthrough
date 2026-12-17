import type { Project } from '../types';
import { formatSharedWith } from './sharing';

/** Who a project is shared with, as the person looking at it would say it; null when nobody else is in it. */
export function describeSharing(project: Pick<Project, 'role' | 'member_count'>): string | null {
  const shared = formatSharedWith(project.member_count);
  if (!shared || project.role === 'owner') return shared;
  const others = project.member_count - 2; // besides the owner and oneself
  if (!others) return 'shared with you';
  return others === 1 ? 'shared with you and 1 other' : `shared with you and ${others} others`;
}
