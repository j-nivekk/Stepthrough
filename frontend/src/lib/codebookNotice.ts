/** Which projects had a question about older versions answered (components/CodebookQuestion.tsx): about a first
 *  codebook, and about a second coding scheme. Each is asked once for each project, until the tab is closed. */

/** One question's answers: kept in sessionStorage under ``key``, and in memory for when that is unavailable
 *  (private window, blocked site data). */
function sessionNotice(key: string) {
  const answered = new Set<string>();

  function stored(): string[] {
    try {
      const parsed: unknown = JSON.parse(sessionStorage.getItem(key) ?? '[]');
      return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
    } catch {
      return [];
    }
  }

  return {
    isAnswered(projectId: string): boolean {
      return answered.has(projectId) || stored().includes(projectId);
    },
    keepAnswered(projectId: string): void {
      answered.add(projectId);
      try {
        sessionStorage.setItem(key, JSON.stringify([...new Set([...stored(), projectId])]));
      } catch {
        // remembered above, until the page reloads
      }
    },
    reset(): void {
      answered.clear();
    },
  };
}

const codebook = sessionNotice('stepthrough.codebook-notice.v1');
const secondScheme = sessionNotice('stepthrough.second-scheme-notice.v1');

export function codebookNoticeAnswered(projectId: string): boolean {
  return codebook.isAnswered(projectId);
}

export function keepCodebookNoticeAnswered(projectId: string): void {
  codebook.keepAnswered(projectId);
}

export function secondSchemeNoticeAnswered(projectId: string): boolean {
  return secondScheme.isAnswered(projectId);
}

export function keepSecondSchemeNoticeAnswered(projectId: string): void {
  secondScheme.keepAnswered(projectId);
}

/** Forget what was kept in memory, as a new page would (for tests). */
export function resetCodebookNoticeMemory(): void {
  codebook.reset();
  secondScheme.reset();
}
