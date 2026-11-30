import { MotionConfig } from 'motion/react';
import { useCallback, useEffect, useState } from 'react';
import { MasterPanelPage } from './components/MasterPanelPage.tsx';
import { OfflineIndicator } from './components/OfflineIndicator.tsx';
import { ParentCabinetPage } from './components/ParentCabinetPage.tsx';
import { PublicSchedulePage } from './components/PublicSchedulePage.tsx';
import { SiteFooter } from './components/SiteFooter.tsx';
import { TopNav, type ActiveView } from './components/TopNav.tsx';
import { applyTheme, getInitialTheme, type ThemeMode } from './utils/theme.ts';

const STORAGE_KEY_FAMILY_TOKEN = 'yasna_active_family_token';

function readSavedToken(): string | null {
  try {
    return (
      localStorage.getItem(STORAGE_KEY_FAMILY_TOKEN) ||
      sessionStorage.getItem(STORAGE_KEY_FAMILY_TOKEN)
    );
  } catch (err) {
    console.warn('[App] Не удалось прочитать токен семьи из storage:', err);
    return null;
  }
}

function parseRoute(rawPath: string): {
  view: ActiveView;
  familyToken: string | null;
  isMasterPreview: boolean;
} {
  const [cleanPath, queryPart = ''] = rawPath.split('?');
  const pathname = cleanPath.split('#')[0] || '/';
  const searchParams = new URLSearchParams(queryPart.split('#')[0]);
  const isMasterPreview = searchParams.get('preview') === '1';

  if (pathname === '/master' || pathname === '/master/login') {
    return { view: 'master', familyToken: null, isMasterPreview: false };
  }
  const lkMatch = pathname.match(/^\/lk\/([^/]+)\/?$/);
  if (lkMatch?.[1]) {
    return {
      view: 'parent',
      familyToken: decodeURIComponent(lkMatch[1]),
      isMasterPreview,
    };
  }
  return { view: 'schedule', familyToken: null, isMasterPreview: false };
}

interface LaunchParamsLike {
  targetURL?: string;
}

interface LaunchQueueLike {
  setConsumer: (consumer: (params: LaunchParamsLike) => void) => void;
}

export default function App() {
  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);
  const [savedFamilyToken, setSavedFamilyToken] = useState<string | null>(readSavedToken);
  const [currentLocation, setCurrentLocation] = useState<string>(() => {
    const initialPath = window.location.pathname;
    const initialSearch = window.location.search;
    if (initialPath === '/' && !initialSearch && !window.location.hash) {
      const token = readSavedToken();
      const isStandalone =
        window.matchMedia('(display-mode: standalone)').matches ||
        (window.navigator as { standalone?: boolean }).standalone === true;
      if (isStandalone && token) {
        const lkPath = `/lk/${encodeURIComponent(token)}`;
        window.history.replaceState({}, '', lkPath);
        return lkPath;
      }
    }
    return `${initialPath}${initialSearch}`;
  });

  useEffect(() => {
    const syncLocation = () => {
      const next = `${window.location.pathname}${window.location.search}`;
      setCurrentLocation((prev) => (prev === next ? prev : next));
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        syncLocation();
      }
    };

    window.addEventListener('popstate', syncLocation);
    window.addEventListener('hashchange', syncLocation);
    document.addEventListener('visibilitychange', onVisibility);

    const launchQueue = (window as unknown as { launchQueue?: LaunchQueueLike }).launchQueue;
    if (launchQueue && typeof launchQueue.setConsumer === 'function') {
      launchQueue.setConsumer((launchParams) => {
        if (!launchParams?.targetURL) return;
        try {
          const parsed = new URL(launchParams.targetURL, window.location.origin);
          if (parsed.origin !== window.location.origin) return;
          const next = `${parsed.pathname}${parsed.search}`;
          if (parsed.pathname.startsWith('/lk/') || parsed.pathname === '/master' || parsed.pathname === '/schedule') {
            if (next !== `${window.location.pathname}${window.location.search}`) {
              window.history.pushState({}, '', next);
            }
            setCurrentLocation(next);
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }
        } catch {
          // Ignore malformed launch URL
        }
      });
    }

    return () => {
      window.removeEventListener('popstate', syncLocation);
      window.removeEventListener('hashchange', syncLocation);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  const navigate = useCallback((nextPath: string) => {
    const normalized = nextPath.startsWith('/') ? nextPath : `/${nextPath}`;
    const current = `${window.location.pathname}${window.location.search}`;
    if (normalized !== current) {
      window.history.pushState({}, '', normalized);
      setCurrentLocation(normalized);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, []);

  const handleTokenValid = useCallback((token: string) => {
    setSavedFamilyToken(token);
    try {
      localStorage.setItem(STORAGE_KEY_FAMILY_TOKEN, token);
      sessionStorage.setItem(STORAGE_KEY_FAMILY_TOKEN, token);
    } catch (err) {
      console.warn('[App] Не удалось сохранить токен семьи в storage:', err);
    }
  }, []);

  const handleTokenInvalid = useCallback(() => {
    setSavedFamilyToken(null);
    try {
      localStorage.removeItem(STORAGE_KEY_FAMILY_TOKEN);
      sessionStorage.removeItem(STORAGE_KEY_FAMILY_TOKEN);
    } catch (err) {
      console.warn('[App] Не удалось очистить токен семьи из storage:', err);
    }
  }, []);

  const handleParentLogout = useCallback(() => {
    handleTokenInvalid();
    if (parseRoute(`${window.location.pathname}${window.location.search}`).view !== 'schedule') {
      navigate('/');
    }
  }, [handleTokenInvalid, navigate]);

  const handleToggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next: ThemeMode = prev === 'dark' ? 'light' : 'dark';
      applyTheme(next);
      return next;
    });
  }, []);

  const route = parseRoute(currentLocation);

  return (
    <MotionConfig reducedMotion="user">
      <div className="flex min-h-screen flex-col overflow-x-clip bg-[#F5F6F8] text-[#111827] transition-colors duration-200">
        <TopNav
          activeView={route.view}
          onNavigate={navigate}
          savedFamilyToken={savedFamilyToken}
          onTokenValid={handleTokenValid}
          onLogout={handleParentLogout}
          theme={theme}
          onToggleTheme={handleToggleTheme}
        />

        <main className="min-w-0 flex-1">
          {route.view === 'schedule' && (
            <PublicSchedulePage
              onNavigate={navigate}
              savedFamilyToken={savedFamilyToken}
              onTokenValid={handleTokenValid}
              onTokenInvalid={handleTokenInvalid}
              onLogout={handleParentLogout}
            />
          )}

          {route.view === 'parent' && route.familyToken && (
            <ParentCabinetPage
              key={route.familyToken}
              token={route.familyToken}
              isPreview={route.isMasterPreview}
              onNavigate={navigate}
              onTokenValid={handleTokenValid}
              onLogout={handleParentLogout}
            />
          )}

          {route.view === 'master' && <MasterPanelPage onNavigate={navigate} />}
        </main>

        <SiteFooter onNavigate={navigate} />
        <OfflineIndicator />
      </div>
    </MotionConfig>
  );
}
