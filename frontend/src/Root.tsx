import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import App from './App';
import { LiveProvider } from './features/live/LiveProvider';
import { CommandProvider } from './lib/commandRegistry';
import { SIGNED_OUT_EVENT, getSession } from './api';
import { AppWatermark } from './components/AppWatermark';
import { LoginScreen } from './features/account/LoginScreen';
import { SetPasswordScreen } from './features/account/SetPasswordScreen';
import { JoinProjectScreen } from './features/projects/JoinProjectScreen';
import { forgetLinkToken, readLinkToken } from './lib/accountLinks';
import { PREFS_CHANGED_EVENT, loadAppPreferences } from './lib/appPreferences';
import { isSharedAccount } from './lib/live';
import { forgetJoinCode, readCurrentJoinParam } from './lib/sharing';
import { applyThemeToDocument } from './lib/theme';
import { enableUsage } from './lib/usage';
import type { SessionInfo } from './types';

const SESSION_KEY = ['session'];

/** Shows the login page or a link's set-password page when needed, and the app once someone is logged in. */
export function Root() {
  const queryClient = useQueryClient();
  const [linkToken, setLinkToken] = useState(() => readLinkToken());
  const [joinParam, setJoinParam] = useState(() => readCurrentJoinParam());
  const sessionQuery = useQuery({
    queryKey: SESSION_KEY,
    queryFn: getSession,
    retry: false,
    staleTime: 30_000,
    refetchInterval: (query) => query.state.data?.user && query.state.data.mode === 'password' ? 30_000 : false,
  });

  useEffect(() => {
    const syncTheme = () => {
      applyThemeToDocument(loadAppPreferences().theme);
    };
    syncTheme();
    const media = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
    window.addEventListener(PREFS_CHANGED_EVENT, syncTheme);
    window.addEventListener('storage', syncTheme);
    media?.addEventListener('change', syncTheme);
    return () => {
      window.removeEventListener(PREFS_CHANGED_EVENT, syncTheme);
      window.removeEventListener('storage', syncTheme);
      media?.removeEventListener('change', syncTheme);
    };
  }, []);

  useEffect(() => {
    // A request found the session gone (logged out elsewhere, expired, switched off): check, then show the login.
    const recheck = () => void queryClient.invalidateQueries({ queryKey: SESSION_KEY });
    const followLink = () => {
      setLinkToken(readLinkToken());
      setJoinParam(readCurrentJoinParam());
    };
    window.addEventListener(SIGNED_OUT_EVENT, recheck);
    window.addEventListener('hashchange', followLink);
    return () => {
      window.removeEventListener(SIGNED_OUT_EVENT, recheck);
      window.removeEventListener('hashchange', followLink);
    };
  }, [queryClient]);

  /** Start over as whoever is now logged in (or nobody), so nothing from the previous person stays cached. */
  function enter(session: SessionInfo) {
    queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== SESSION_KEY[0] });
    queryClient.setQueryData(SESSION_KEY, session);
  }

  if (linkToken) {
    return (
      <>
        <SetPasswordScreen
          onDone={(session) => {
            forgetLinkToken();
            setLinkToken(null);
            if (session) enter(session);
          }}
          token={linkToken}
        />
        <AppWatermark />
      </>
    );
  }

  const session = sessionQuery.data ?? null;
  if (sessionQuery.isPending) {
    return <div className="entry-screen" />;
  }
  if (session?.mode === 'password' && !session.user) {
    return (
      <>
        <LoginScreen
          external={session.external_accounts ?? null}
          joining={Boolean(joinParam)}
          onLoggedIn={enter}
          setupNeeded={Boolean(session.setup_needed)}
        />
        <AppWatermark />
      </>
    );
  }
  if (session?.mode === 'none' && joinParam) {
    return (
      <>
        <JoinProjectScreen
          noLogins
          onCancel={() => {
            forgetJoinCode();
            setJoinParam(null);
          }}
          onJoined={() => undefined}
        />
        <AppWatermark />
      </>
    );
  }
  // Without an answer (the backend is not running yet), the app's own notices explain what is wrong.
  // Many people signed in to one shared account see each other's changes as they happen.
  const shared = session?.mode === 'password' && isSharedAccount(session.user);
  // Usage is reported where the server records it: logins, and not an administrator (backend/app/usage.py).
  enableUsage(Boolean(session?.mode === 'password' && session.user && !session.user.is_admin));
  return (
    <LiveProvider enabled={shared}>
      <CommandProvider>
        <App
          initialJoinCode={session?.mode === 'password' && session.user ? joinParam : null}
          onClearInitialJoin={() => {
            forgetJoinCode();
            setJoinParam(null);
          }}
          onSessionChange={enter}
          session={session}
        />
      </CommandProvider>
    </LiveProvider>
  );
}
