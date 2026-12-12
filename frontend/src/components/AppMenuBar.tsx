import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { ActionMenu, type ActionItem } from './ActionMenu';
import { OPEN_COMMAND_BAR_EVENT } from './CommandBar';
import { StepthroughMark } from './StepthroughMark';
import { WHATS_NEW_VERSION } from './WhatsNewTour';

/** Height of the pinned top menu bar in CSS pixels (matches `--menubar-height` in styles.css). */
export const MENUBAR_HEIGHT = 36;

export type AppGuide = 'demo' | 'pathways' | 'whats-new';

export interface AppMenuActions {
  openAbout: () => void;
  openSettings: () => void;
  openGuide: (guide: AppGuide) => void;
}

const AppMenuContext = createContext<AppMenuActions | null>(null);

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
 * - Far left: Stepthrough boot mark acting as the app menu (about, settings, guides, command bar)
 * - Left: permanently expanded stage or admin navigation
 * - Center: active project name
 * - Right: status & view controls
 */
export function AppMenuBar({ left, center, right, className }: AppMenuBarProps) {
  const actions = useContext(AppMenuContext);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null);
  const menuOpen = menuPos !== null;

  useEffect(() => {
    if (!menuOpen) return;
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
        { label: 'how it works', divider: true, run: () => actions.openGuide('demo') },
        { label: 'how to work with pathways', run: () => actions.openGuide('pathways') },
        { label: `what's new in ${WHATS_NEW_VERSION}`, run: () => actions.openGuide('whats-new') },
        {
          label: 'command bar',
          hint: '/',
          divider: true,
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
