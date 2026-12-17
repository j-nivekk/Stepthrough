import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  applyBackdropCommand,
  BACKDROP_CHANGED_EVENT,
  BACKDROP_SCENES,
  getEntryBackdropState,
  type EntryBackdropState,
} from '../lib/entryBackdrop';
import type { ThemePreference } from '../lib/theme';
import type { ProjectRole } from '../types';
import { ActionMenu, type ActionItem } from './ActionMenu';
import { OPEN_COMMAND_BAR_EVENT } from './CommandBar';
import { StepthroughMark } from './StepthroughMark';
import { WHATS_NEW_VERSION } from './WhatsNewTour';

/** Height of the pinned top menu bar in CSS pixels (matches `--menubar-height` in styles.css). */
export const MENUBAR_HEIGHT = 36;

export type AppGuide = 'demo' | 'pathways' | 'whats-new';

export interface ProjectMenuSummary {
  id: string;
  name: string;
  recordingCount: number;
  role: ProjectRole;
  memberCount: number;
  canShare: boolean;
}

export interface ProjectsMenuData {
  projects: ProjectMenuSummary[];
  activeProjectId: string | null;
  isCreating: boolean;
  isImporting: boolean;
  isDeleting: boolean;
  onOpenProject: (projectId: string) => void;
  onCreateProject: () => void;
  onImportProjectFile: () => void;
  onShareProject?: (projectId: string) => void;
  onExportProject?: (projectId: string) => void;
  onDeleteProject?: (projectId: string, projectName: string) => void;
}

export interface AnalysisMenuVideoSummary {
  id: string;
  filename: string;
  durationTc?: string;
  runCount?: number;
}

export interface AnalysisMenuRunSummary {
  id: string;
  label: string;
  note: string;
}

export interface AnalysisMenuData {
  recordings: AnalysisMenuVideoSummary[];
  runs: AnalysisMenuRunSummary[];
  selectedRecordingId: string | null;
  selectedRunId: string | null;
  onSelectRecording: (recordingId: string) => void;
  onSelectRun: (runId: string) => void;
  reviewMode?: 'steps' | 'pathway';
  canSwitchReviewMode?: boolean;
  onSetReviewMode?: (mode: 'steps' | 'pathway') => void;
  canCompareRuns?: boolean;
  onCompareRuns?: () => void;
  canExportAll?: boolean;
  canExportAccepted?: boolean;
  exportPending?: boolean;
  hasDimensions?: boolean;
  onExportRun?: (mode: 'accepted' | 'all') => void;
  onDownloadCodebook?: () => void;
  onDownloadPathwayTables?: () => void;
  onChooseExport?: () => void;
  canDownloadPathway?: boolean;
  onDownloadPathway?: (format: 'png' | 'svg') => void;
}

export interface AppMenuActions {
  openAbout: () => void;
  openSettings: () => void;
  openGuide: (guide: AppGuide) => void;
  theme: ThemePreference;
  onSetTheme: (theme: ThemePreference) => void;
  projectsMenu?: ProjectsMenuData;
  analysisMenu?: AnalysisMenuData;
}

const AppMenuContext = createContext<AppMenuActions | null>(null);

export function useAppMenu(): AppMenuActions | null {
  return useContext(AppMenuContext);
}

export function AppMenuProvider({ actions, children }: { actions: AppMenuActions; children: ReactNode }) {
  return <AppMenuContext.Provider value={actions}>{children}</AppMenuContext.Provider>;
}

export interface AppMenuBarProps {
  /** Navigation items placed beside the Stepthrough mark on the left. */
  left: ReactNode;
  /** Centered title (typically the active project name). */
  center?: ReactNode;
  /** Right-aligned status and view controls. */
  right?: ReactNode;
  className?: string;
}

/**
 * Full-width pinned top menu bar inspired by the macOS menu bar:
 * - Far left: Stepthrough boot mark acting as the app menu (about, settings, theme, backdrop, guides, command bar)
 * - Left: permanently expanded stage or admin navigation
 * - Center: active project name
 * - Right: status & view controls
 */
export function AppMenuBar({ left, center, right, className }: AppMenuBarProps) {
  const actions = useContext(AppMenuContext);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null);
  const [backdropState, setBackdropState] = useState<EntryBackdropState>(() => getEntryBackdropState());
  const menuOpen = menuPos !== null;

  useEffect(() => {
    const syncBackdrop = () => setBackdropState(getEntryBackdropState());
    window.addEventListener(BACKDROP_CHANGED_EVENT, syncBackdrop);
    return () => window.removeEventListener(BACKDROP_CHANGED_EVENT, syncBackdrop);
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    setBackdropState(getEntryBackdropState());
    const closeOutside = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('.pathway-menu') || target?.closest('[data-menubar-brand]')) return;
      setMenuPos(null);
    };
    const closeOnResize = () => setMenuPos(null);
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setMenuPos(null);
      triggerRef.current?.focus();
    };
    window.addEventListener('pointerdown', closeOutside, true);
    window.addEventListener('resize', closeOnResize);
    document.addEventListener('keydown', closeOnEscape, true);
    return () => {
      window.removeEventListener('pointerdown', closeOutside, true);
      window.removeEventListener('resize', closeOnResize);
      document.removeEventListener('keydown', closeOnEscape, true);
    };
  }, [menuOpen]);

  function toggleMenu() {
    if (!actions) return;
    if (menuOpen) {
      setMenuPos(null);
      return;
    }
    const rect = triggerRef.current?.getBoundingClientRect();
    setMenuPos({ x: rect ? Math.round(rect.left) : 10, y: rect ? Math.round(rect.bottom + 5) : MENUBAR_HEIGHT + 4 });
  }

  const menuItems: ActionItem[] = actions
    ? [
        { label: 'about stepthrough', run: () => actions.openAbout() },
        { label: 'settings', run: () => actions.openSettings() },
        {
          label: 'theme',
          divider: true,
          items: (['light', 'dark', 'system'] as const).map((option) => ({
            label: option,
            hint: actions.theme === option ? 'now' : undefined,
            disabled: actions.theme === option,
            run: () => actions.onSetTheme(option),
          })),
        },
        {
          label: 'backdrop',
          items: [
            {
              label: 'off',
              hint: !backdropState.enabled ? 'now' : undefined,
              disabled: !backdropState.enabled,
              run: () => {
                applyBackdropCommand('off');
              },
            },
            {
              label: 'random',
              divider: true,
              run: () => {
                applyBackdropCommand('random');
              },
            },
            ...BACKDROP_SCENES.map((scene, index) => ({
              label: scene,
              divider: index === 0,
              hint: backdropState.enabled && backdropState.scene === scene ? 'now' : undefined,
              disabled: backdropState.enabled && backdropState.scene === scene,
              run: () => {
                applyBackdropCommand(scene);
              },
            })),
          ],
        },
        {
          label: 'guides',
          divider: true,
          items: [
            { label: 'how it works', run: () => actions.openGuide('demo') },
            { label: 'how to work with pathways', run: () => actions.openGuide('pathways') },
            { label: `what's new in ${WHATS_NEW_VERSION}`, run: () => actions.openGuide('whats-new') },
          ],
        },
        {
          label: 'command bar',
          hint: '/',
          divider: true,
          className: 'is-command-bar',
          render: (engaged) => <CommandBarMenuRow engaged={engaged} />,
          run: () => window.dispatchEvent(new Event(OPEN_COMMAND_BAR_EVENT)),
        },
      ]
    : [];

  return (
    <header className={`app-menubar${className ? ` ${className}` : ''}`}>
      <div className="app-menubar-left">
        <button
          aria-expanded={actions ? menuOpen : undefined}
          aria-haspopup={actions ? 'menu' : undefined}
          aria-label="stepthrough menu"
          className={`app-menubar-brand${menuOpen ? ' is-open' : ''}`}
          data-menubar-brand=""
          onClick={toggleMenu}
          ref={triggerRef}
          title="stepthrough menu"
          type="button"
        >
          <StepthroughMark className="app-menubar-mark" />
          <span className="app-menubar-appname">stepthrough</span>
        </button>
        {left}
      </div>

      <div className="app-menubar-center">{center}</div>

      <div className="app-menubar-right">{right}</div>

      {menuPos && menuItems.length ? (
        <ActionMenu
          bounds={{ left: 6, right: window.innerWidth - 6, top: MENUBAR_HEIGHT + 2, bottom: window.innerHeight - 6 }}
          items={menuItems}
          onClose={() => setMenuPos(null)}
          x={menuPos.x}
          y={menuPos.y}
        />
      ) : null}
    </header>
  );
}

const DEMO_COMMANDS = ['open run 2', 'accept 3-7', 'set theme', 'set zoom 80', 'export svg', 'help keys'] as const;
// Organic mechanical keystroke intervals (ms) so typing feels hand-struck rather than metronomic.
const KEYSTROKE_CADENCE = [68, 46, 84, 52, 92, 44, 74, 58] as const;

/** Playful analogue mini-CRT row for "command bar": flush left label, idle blinking cursor at rest,
 *  and organic typewriter-paced slash commands with a brief phosphor return flash on hover/focus. */
function CommandBarMenuRow({ engaged }: { engaged: boolean }) {
  const [typed, setTyped] = useState('');
  const [returned, setReturned] = useState(false);
  const [strikeKey, setStrikeKey] = useState(0);

  useEffect(() => {
    if (!engaged) {
      setTyped('');
      setReturned(false);
      return;
    }
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      setTyped('');
      setReturned(false);
      return;
    }

    let wordIndex = 0;
    let charIndex = 0;
    let phase: 'typing' | 'return' | 'deleting' = 'typing';
    let cadenceTick = 0;
    let timer = 0;

    const step = () => {
      const word = DEMO_COMMANDS[wordIndex];
      if (phase === 'typing') {
        charIndex += 1;
        setTyped(word.slice(0, charIndex));
        setStrikeKey((n) => n + 1);
        if (charIndex >= word.length) {
          phase = 'return';
          timer = window.setTimeout(step, 260);
        } else {
          const delay = KEYSTROKE_CADENCE[cadenceTick % KEYSTROKE_CADENCE.length];
          cadenceTick += 1;
          timer = window.setTimeout(step, delay);
        }
      } else if (phase === 'return') {
        setReturned(true);
        phase = 'deleting';
        timer = window.setTimeout(() => {
          setReturned(false);
          step();
        }, 720);
      } else {
        charIndex -= 1;
        setTyped(word.slice(0, charIndex));
        if (charIndex <= 0) {
          phase = 'typing';
          wordIndex = (wordIndex + 1) % DEMO_COMMANDS.length;
          timer = window.setTimeout(step, 240);
        } else {
          timer = window.setTimeout(step, 28);
        }
      }
    };

    timer = window.setTimeout(step, 190);
    return () => window.clearTimeout(timer);
  }, [engaged]);

  const head = typed.length > 1 ? typed.slice(0, -1) : '';
  const tail = typed.length > 0 ? typed.slice(-1) : '';

  return (
    <>
      <span className="pathway-menu-main">
        <span className="pathway-menu-label">command bar</span>
      </span>
      <span
        aria-hidden="true"
        className={`cmd-menu-terminal${engaged ? ' is-engaged' : ''}${returned ? ' is-returned' : ''}`}
      >
        <span className="cmd-menu-screen">
          <span className="cmd-menu-slash">/</span>
          {head ? <span className="cmd-menu-typed">{head}</span> : null}
          {tail ? (
            <span className="cmd-menu-typed cmd-menu-strike" key={strikeKey}>
              {tail}
            </span>
          ) : null}
          <span className="cmd-menu-caret" />
        </span>
      </span>
    </>
  );
}
