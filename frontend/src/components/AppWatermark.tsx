import { useEffect, useRef, useState } from 'react';
import { APP_COMMIT, APP_VERSION, BUILD_LABEL, DOI, REPOSITORY_URL, VERSION_LABEL } from '../lib/buildInfo';
import { OPEN_COMMAND_BAR_EVENT } from './CommandBar';
import type { AppGuide } from './AppMenuBar';
import { HowItWorksDemo } from './howItWorks/HowItWorksDemo';
import { PathwayTutorial } from './pathwayTutorial/PathwayTutorial';
import { WHATS_NEW_VERSION, WhatsNewTour } from './WhatsNewTour';
import { track } from '../lib/usage';

const APP_IDENTITY = `stepthrough, ${VERSION_LABEL}`;
/** How far down the page before the orange "↑ top" extension appears beside the watermark. */
const TOP_SCROLL_THRESHOLD = 240;

/** The panels that open from the bottom-right corner. Only one is open at a time. */
export type CornerPanel = 'account' | 'settings' | 'about';

interface AppWatermarkProps {
  /** Who is logged in, as a button that opens the account panel; left out when the app has no logins. */
  accountLabel?: string | null;
  /** Whether this account can share projects and join them, for the tour of what's new. */
  canShare?: boolean;
  /** Left out where settings make no sense yet (the login page). */
  withSettings?: boolean;
  /** Which corner panel is open, kept by the page so that opening one closes the others. Without it (the login
   *  page, which has only "about"), the watermark keeps track itself. */
  openPanel?: CornerPanel | null;
  onOpenPanel?: (panel: CornerPanel | null) => void;
  /** Controlled guide modal (shared with the top-left Stepthrough menu); falls back to local state on login. */
  openGuide?: AppGuide | null;
  onOpenGuide?: (guide: AppGuide | null) => void;
}

export function AppWatermark({
  accountLabel,
  canShare = false,
  withSettings = false,
  openPanel,
  onOpenPanel,
  openGuide,
  onOpenGuide,
}: AppWatermarkProps) {
  const [ownPanel, setOwnPanel] = useState<CornerPanel | null>(null);
  const [ownGuide, setOwnGuide] = useState<AppGuide | null>(null);
  const [showTop, setShowTop] = useState(false);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const panel = onOpenPanel ? openPanel ?? null : ownPanel;
  const setPanel = onOpenPanel ?? setOwnPanel;
  const guide = onOpenGuide ? openGuide ?? null : ownGuide;
  const setGuide = onOpenGuide ?? setOwnGuide;
  const showAbout = panel === 'about';

  useEffect(() => {
    function syncTop() {
      setShowTop(window.scrollY > TOP_SCROLL_THRESHOLD);
    }
    syncTop();
    window.addEventListener('scroll', syncTop, { passive: true });
    window.addEventListener('resize', syncTop, { passive: true });
    return () => {
      window.removeEventListener('scroll', syncTop);
      window.removeEventListener('resize', syncTop);
    };
  }, []);

  function scrollToTop() {
    const behavior: ScrollBehavior = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
    window.scrollTo({ top: 0, behavior });
  }

  useEffect(() => {
    if (!showAbout) {
      return;
    }

    // A click elsewhere closes "about". Clicks on the other corner buttons open their own panel instead, which
    // closes this one too.
    function handlePointerDown(event: MouseEvent) {
      if (shellRef.current?.contains(event.target as Node)) {
        return;
      }
      setPanel(null);
    }

    // Escape closes it, as it does the account and settings panels.
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setPanel(null);
    }

    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [showAbout, setPanel]);

  return (
    <div className={`app-watermark-shell ${showTop ? 'has-top' : ''}`} ref={shellRef}>
      <span aria-hidden={!showTop} className="app-watermark-top-wrap">
        <span className="app-watermark-top-inner">
          <button
            aria-label="back to top"
            className="app-watermark-top"
            onClick={scrollToTop}
            tabIndex={showTop ? 0 : -1}
            title="back to top"
            type="button"
          >
            ↑ top
          </button>
        </span>
      </span>
      <div className="app-watermark-body">
        <span className="app-watermark-text">{APP_IDENTITY}</span>
        {accountLabel ? (
          <button
            aria-expanded={panel === 'account'}
            aria-label={`account: ${accountLabel}`}
            className={`app-watermark-about app-watermark-account ${panel === 'account' ? 'active' : ''}`}
            data-corner-panel-trigger="account"
            onClick={() => setPanel(panel === 'account' ? null : 'account')}
            type="button"
          >
            {accountLabel}
          </button>
        ) : null}
        {withSettings ? (
          <button
            aria-expanded={panel === 'settings'}
            className={`app-watermark-about ${panel === 'settings' ? 'active' : ''}`}
            data-corner-panel-trigger="settings"
            onClick={() => setPanel(panel === 'settings' ? null : 'settings')}
            type="button"
          >
            settings
          </button>
        ) : null}
        <button
          aria-expanded={showAbout}
          className={`app-watermark-about ${showAbout ? 'active' : ''}`}
          onClick={() => setPanel(showAbout ? null : 'about')}
          type="button"
        >
          about
        </button>
        {withSettings ? (
          <button
            aria-label="open command bar"
            className="app-watermark-command"
            onClick={() => {
              setPanel(null);
              window.dispatchEvent(new Event(OPEN_COMMAND_BAR_EVENT));
            }}
            title="open command bar (/)"
            type="button"
          >
            /
          </button>
        ) : null}
      </div>
      {showAbout ? (
        // The same grey panel as account and settings: a header to close it by, then its sections.
        <div aria-label="about stepthrough" className="app-settings-panel" role="dialog">
          <div className="app-settings-header">
            <span>about</span>
            <button aria-label="close about" className="app-settings-close" onClick={() => setPanel(null)} type="button">
              ×
            </button>
          </div>
          <div className="app-settings-section">
            <p className="app-about-text">
              stepthrough turns screen recordings into reviewable walkthrough steps for app and interface research.
            </p>
          </div>
          <div className="app-settings-section">
            <p className="app-settings-section-label">guides</p>
            <button
              className="app-about-link"
              onClick={() => {
                setPanel(null);
                setGuide('demo');
              }}
              type="button"
            >
              how it works
            </button>
            <button
              className="app-about-link"
              onClick={() => {
                setPanel(null);
                setGuide('pathways');
                track({ kind: 'tutorial_opened', from: 'about' });
              }}
              type="button"
            >
              how to work with pathways
            </button>
            <button
              className="app-about-link"
              onClick={() => {
                setPanel(null);
                setGuide('whats-new');
              }}
              type="button"
            >
              what's new in {WHATS_NEW_VERSION}
            </button>
          </div>
          <div className="app-settings-section">
            <p className="app-settings-section-label">version</p>
            <p className="app-about-text">
              {APP_VERSION}
              {BUILD_LABEL ? `, ${BUILD_LABEL}` : ''}
              {APP_COMMIT ? (
                <span className="app-about-commit" title="the commit this copy was built from">
                  , {APP_COMMIT}
                </span>
              ) : null}
            </p>
            <div className="app-about-links">
              <a className="app-about-link" href={REPOSITORY_URL} rel="noreferrer" target="_blank" title={REPOSITORY_URL}>
                GitHub
                <OutArrow />
              </a>
              <a className="app-about-link" href={`https://doi.org/${DOI}`} rel="noreferrer" target="_blank" title={`doi:${DOI}`}>
                DOI (Zenodo)
                <OutArrow />
              </a>
            </div>
          </div>
        </div>
      ) : null}
      {guide === 'demo' ? <HowItWorksDemo onClose={() => setGuide(null)} /> : null}
      {guide === 'pathways' ? <PathwayTutorial onClose={() => setGuide(null)} /> : null}
      {guide === 'whats-new' ? <WhatsNewTour canShare={canShare} onClose={() => setGuide(null)} /> : null}
    </div>
  );
}

/** The up-right arrow after a link that opens another website. */
function OutArrow() {
  return (
    <svg aria-hidden="true" className="app-about-arrow" height="9" viewBox="0 0 9 9" width="9">
      <path d="M1.5 7.5 7.5 1.5M3 1.5h4.5V6" />
    </svg>
  );
}
