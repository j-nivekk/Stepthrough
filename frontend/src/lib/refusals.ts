/** The server's answer in an ApiError (api.ts); undefined for a lost connection. */
function statusOf(error: unknown): number | undefined {
  return error instanceof Error && 'status' in error && typeof error.status === 'number' ? error.status : undefined;
}

/** In every message about something that is not there any more, so that one does not replace another. */
export const GONE = 'deleted in another browser meanwhile';

/** Changed (409) or deleted (404) by someone else since this page loaded it: what is on screen is out of date. */
export function isOutOfDate(error: unknown): boolean {
  return statusOf(error) === 409 || statusOf(error) === 404;
}

export function isGone(error: unknown): boolean {
  return statusOf(error) === 404;
}

/** What to tell about a change the server refused. "Run not found" says little to someone who is looking at it. */
export function refusalMessage(error: Error): string {
  return isGone(error) ? `This was ${GONE}.` : error.message;
}

/** Whether to ask the server again: after a lost connection or a fault, up to three times, but not after a clear
 *  answer such as "not found", which would only keep an out-of-date page on screen for seconds. */
export function retryQuery(failures: number, error: unknown): boolean {
  const status = statusOf(error) ?? 0;
  return failures < 3 && !(status >= 400 && status < 500);
}
