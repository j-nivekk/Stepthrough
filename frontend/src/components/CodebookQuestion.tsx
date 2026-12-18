import { useState } from 'react';
import { getProjectFileSize, projectFileUrl } from '../api';
import { formatSize } from '../lib/visitors';
import type { ConfirmRequest } from './ConfirmDialog';

/** The first version that reads project files with a coding scheme (format 2 in backend/app/project_file.py). */
const CODEBOOKS_SINCE = {
  version: '1.5.7',
  url: 'https://github.com/j-nivekk/Stepthrough/releases/tag/v1.5.7',
};

/** The first version that reads project files with several coding schemes (format 3): the release that brings them,
 *  so change it if that release gets another number. */
const SCHEMES_SINCE = {
  version: '1.6.0',
  url: 'https://github.com/j-nivekk/Stepthrough/releases/tag/v1.6.0',
};

/** Asked before a project gets its first dimension, from the editor, an import or a command: from then on its project
 *  file no longer opens in earlier versions. */
export function codebookQuestion(projectId: string): ConfirmRequest {
  return {
    message: "by adding a codebook, you won't be able to import this project into older stepthrough versions.",
    detail: (
      <>
        <p>
          projects with a codebook (coding scheme) are only supported in{' '}
          <a className="confirm-dialog-link" href={CODEBOOKS_SINCE.url} rel="noreferrer" target="_blank">
            stepthrough {CODEBOOKS_SINCE.version}
            <span aria-hidden="true">↗</span>
          </a>{' '}
          and later.
        </p>
        <ExportFirst projectId={projectId} />
      </>
    ),
    confirmLabel: 'dismiss and continue',
    caution: true,
  };
}

/** Asked before a project gets its second coding scheme, new, a copy or from a codebook: from then on its project
 *  file no longer opens in versions before several schemes. */
export function secondSchemeQuestion(projectId: string): ConfirmRequest {
  return {
    message: "by adding a second coding scheme, you won't be able to import this project into older stepthrough versions.",
    detail: (
      <>
        <p>
          projects with several coding schemes are only supported in{' '}
          <a className="confirm-dialog-link" href={SCHEMES_SINCE.url} rel="noreferrer" target="_blank">
            stepthrough {SCHEMES_SINCE.version}
            <span aria-hidden="true">↗</span>
          </a>{' '}
          and later.
        </p>
        <ExportFirst projectId={projectId} />
      </>
    ),
    confirmLabel: 'dismiss and continue',
    caution: true,
  };
}

/** The project as it is now, as a file older versions open. The question stays open while it downloads. */
function ExportFirst({ projectId }: { projectId: string }) {
  const [note, setNote] = useState('');

  async function sayHowItGoes() {
    setNote('the download has started.');
    try {
      const size = await getProjectFileSize(projectId);
      if (size.bytes > size.limit_bytes) {
        setNote(`the download has started: about ${formatSize(size.bytes)}, more than this server takes back in.`);
      }
    } catch {
      // without an answer about its size, the download itself still works
    }
  }

  return (
    <>
      <p>
        if you plan to import this project into an earlier version,{' '}
        <a
          className="confirm-dialog-link"
          href={projectFileUrl(projectId)}
          onClick={() => void sayHowItGoes()}
          rel="noreferrer"
          target="_blank"
        >
          export this project
        </a>{' '}
        before continuing.
      </p>
      <p className="confirm-dialog-note" role="status">
        {note}
      </p>
    </>
  );
}
