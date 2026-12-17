/** Which projects had the question about codebooks answered (components/CodebookQuestion.tsx): asked once for each,
 *  until the tab is closed. */

const SESSION_KEY = 'stepthrough.codebook-notice.v1';

/** Also kept here, for when sessionStorage is unavailable (private window, blocked site data). */
const answered = new Set<string>();

function stored(): string[] {
  try {
    const parsed: unknown = JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

export function codebookNoticeAnswered(projectId: string): boolean {
  return answered.has(projectId) || stored().includes(projectId);
}

export function keepCodebookNoticeAnswered(projectId: string): void {
  answered.add(projectId);
  try {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify([...new Set([...stored(), projectId])]));
  } catch {
    // remembered above, until the page reloads
  }
}

/** Forget what was kept in memory, as a new page would (for tests). */
export function resetCodebookNoticeMemory(): void {
  answered.clear();
}
