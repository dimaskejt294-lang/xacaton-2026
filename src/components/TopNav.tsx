import {
  ArrowRight,
  HelpCircle,
  KeyRound,
  LogIn,
  LogOut,
  Menu,
  Moon,
  Phone,
  Sun,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import React, { useState } from 'react';
import type { ThemeMode } from '../utils/theme.ts';
import { BrandLogo } from './BrandLogo.tsx';
import { PWAInstallButton } from './PWAInstallButton.tsx';

export type ActiveView = 'schedule' | 'parent' | 'master';

interface TopNavProps {
  activeView: ActiveView;
  onNavigate: (path: string) => void;
  savedFamilyToken: string | null;
  onTokenValid?: (token: string) => void;
  onLogout?: () => void;
  theme: ThemeMode;
  onToggleTheme: () => void;
}

export const TopNav: React.FC<TopNavProps> = ({
  activeView,
  onNavigate,
  savedFamilyToken,
  onTokenValid,
  onLogout,
  theme,
  onToggleTheme,
}) => {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [loginModalOpen, setLoginModalOpen] = useState(false);
  const [linkInput, setLinkInput] = useState('');
  const [linkError, setLinkError] = useState<string | null>(null);
  const [resolvingLink, setResolvingLink] = useState(false);
  const [showForgotHelp, setShowForgotHelp] = useState(false);

  const handleLink = (path: string) => {
    setMobileOpen(false);
    onNavigate(path);
  };

  const handleLogout = () => {
    setMobileOpen(false);
    onLogout?.();
  };

  const openLoginModal = () => {
    setMobileOpen(false);
    setLinkError(null);
    setShowForgotHelp(false);
    setLoginModalOpen(true);
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!linkInput.trim()) {
      setLinkError('Вставьте вашу персональную ссылку /lk/... или код доступа');
      return;
    }
    setResolvingLink(true);
    setLinkError(null);
    try {
      const res = await fetch(
        `/api/public/resolve-link?input=${encodeURIComponent(linkInput.trim())}`,
        { cache: 'no-store' }
      );
      const body = (await res.json()) as { token?: string; error?: string };
      if (!res.ok || !body.token) {
        setLinkError(body.error || 'Персональная ссылка не найдена');
        return;
      }
      onTokenValid?.(body.token);
      setLoginModalOpen(false);
      setLinkInput('');
      onNavigate(`/lk/${body.token}`);
    } catch {
      setLinkError('Ошибка сети при проверке ссылки');
    } finally {
      setResolvingLink(false);
    }
  };

  return (
    <>
      <header className="sticky top-0 z-30 border-b border-[#E5E7EB] bg-white/95 backdrop-blur-sm">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-3 py-2 sm:gap-6 sm:px-6 sm:py-2.5">
          {/* Zone 1: Brand Wordmark */}
          <button
            type="button"
            onClick={() => handleLink('/schedule')}
            className="flex min-w-0 shrink cursor-pointer items-center gap-2 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#C86D2D] sm:gap-2.5"
          >
            <BrandLogo variant="theme" className="h-8 w-8 shrink-0 rounded-full sm:h-10 sm:w-10" />
            <div className="flex min-w-0 flex-col leading-tight">
              <span className="whitespace-nowrap font-display text-sm font-bold tracking-tight text-[#111827] sm:text-base">
                Ясна
              </span>
              <span className="truncate text-[10px] font-medium text-[#6B7280] sm:text-[11px]">
                школа труда · Сургут
              </span>
            </div>
          </button>

          {/* Zone 2: Navigation Links */}
          <nav className="hidden items-center gap-6 md:flex">
            <button
              type="button"
              onClick={() => handleLink('/schedule')}
              className={`cursor-pointer whitespace-nowrap shrink-0 text-sm font-medium transition-colors ${
                activeView === 'schedule'
                  ? 'text-[#C86D2D]'
                  : 'text-[#6B7280] hover:text-[#111827]'
              }`}
            >
              Расписание
            </button>
            <button
              type="button"
              onClick={() => {
                handleLink('/schedule');
                setTimeout(() => {
                  document.getElementById('formats-section')?.scrollIntoView({ behavior: 'smooth' });
                }, 80);
              }}
              className="cursor-pointer whitespace-nowrap shrink-0 text-sm font-medium text-[#6B7280] transition-colors hover:text-[#111827]"
            >
              Тарифы и форматы
            </button>
            <button
              type="button"
              onClick={() => {
                if (savedFamilyToken) {
                  handleLink(`/lk/${savedFamilyToken}`);
                } else {
                  openLoginModal();
                }
              }}
              className={`cursor-pointer whitespace-nowrap shrink-0 text-sm font-medium transition-colors ${
                activeView === 'parent'
                  ? 'text-[#C86D2D]'
                  : 'text-[#6B7280] hover:text-[#111827]'
              }`}
            >
              Личный кабинет
            </button>
            <button
              type="button"
              onClick={() => handleLink('/master')}
              className={`cursor-pointer whitespace-nowrap shrink-0 text-sm font-medium transition-colors ${
                activeView === 'master'
                  ? 'text-[#C86D2D]'
                  : 'text-[#6B7280] hover:text-[#111827]'
              }`}
            >
              Панель мастера
            </button>
          </nav>

          {/* Zone 3: Compact Login Button + Install (desktop) + Theme + Mobile Menu */}
          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            <div className="hidden md:block">
              <PWAInstallButton variant="nav" familyToken={savedFamilyToken} />
            </div>

            {activeView !== 'parent' ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    if (savedFamilyToken) {
                      handleLink(`/lk/${savedFamilyToken}`);
                    } else {
                      openLoginModal();
                    }
                  }}
                  className="inline-flex min-h-[38px] shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-xl bg-[#C86D2D] px-2.5 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-[#B05B20] sm:min-h-[40px] sm:px-3.5 sm:text-sm"
                >
                  <LogIn
                    className={`${savedFamilyToken ? 'hidden sm:inline' : ''} h-3.5 w-3.5 sm:h-4 sm:w-4`}
                    strokeWidth={1.75}
                  />
                  <span>{savedFamilyToken ? 'Кабинет' : 'Войти'}</span>
                </button>
                {savedFamilyToken && onLogout && (
                  <button
                    type="button"
                    onClick={handleLogout}
                    title="Выйти из аккаунта на главную"
                    className="inline-flex min-h-[38px] shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-xl border border-[#E5E7EB] bg-white px-2.5 text-xs font-medium text-[#374151] transition-colors hover:border-[#FECACA] hover:bg-[#FEF2F2] hover:text-[#991B1B] sm:min-h-[40px] sm:px-3.5 sm:text-sm"
                  >
                    <LogOut className="h-3.5 w-3.5 sm:h-4 sm:w-4" strokeWidth={1.75} />
                    <span>Выйти</span>
                  </button>
                )}
              </>
            ) : (
              onLogout && (
                <button
                  type="button"
                  onClick={handleLogout}
                  title="Выйти из кабинета на главную страницу"
                  className="inline-flex min-h-[38px] shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-xl border border-[#E5E7EB] bg-white px-3 text-xs font-medium text-[#374151] transition-colors hover:border-[#FECACA] hover:bg-[#FEF2F2] hover:text-[#991B1B] sm:min-h-[40px] sm:px-3.5 sm:text-sm"
                >
                  <LogOut className="h-3.5 w-3.5 sm:h-4 sm:w-4" strokeWidth={1.75} />
                  <span>Выйти</span>
                </button>
              )
            )}

            <button
              type="button"
              aria-label="Открыть меню"
              onClick={() => setMobileOpen((prev) => !prev)}
              className="inline-flex min-h-[38px] min-w-[38px] shrink-0 cursor-pointer items-center justify-center rounded-xl border border-[#E5E7EB] bg-white text-[#111827] md:hidden"
            >
              {mobileOpen ? (
                <X className="h-5 w-5" strokeWidth={1.5} />
              ) : (
                <Menu className="h-5 w-5" strokeWidth={1.5} />
              )}
            </button>

            <button
              type="button"
              onClick={onToggleTheme}
              aria-label={theme === 'dark' ? 'Включить светлую тему' : 'Включить тёмную тему'}
              title={theme === 'dark' ? 'Светлая тема' : 'Тёмная тема'}
              className="inline-flex min-h-[38px] min-w-[38px] shrink-0 cursor-pointer items-center justify-center rounded-xl border border-[#E5E7EB] bg-[#F9FAFB] text-[#111827] transition-colors hover:bg-[#F3F4F6] sm:min-h-[40px] sm:min-w-[40px]"
            >
              {theme === 'dark' ? (
                <Sun className="h-4 w-4 text-[#C86D2D]" strokeWidth={1.75} />
              ) : (
                <Moon className="h-4 w-4 text-[#6B7280]" strokeWidth={1.75} />
              )}
            </button>
          </div>
        </div>

        <AnimatePresence>
          {mobileOpen && (
            <motion.div
              initial={{ opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
              className="border-t border-[#E5E7EB] bg-white px-4 py-3 md:hidden"
            >
              <div className="flex flex-col gap-1.5">
                <button
                  type="button"
                  onClick={() => handleLink('/schedule')}
                  className="min-h-[44px] w-full cursor-pointer rounded-xl px-3 text-left text-sm font-medium text-[#111827] hover:bg-[#F5F6F8]"
                >
                  Расписание и запись
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (savedFamilyToken) {
                      handleLink(`/lk/${savedFamilyToken}`);
                    } else {
                      openLoginModal();
                    }
                  }}
                  className="min-h-[44px] w-full cursor-pointer rounded-xl px-3 text-left text-sm font-medium text-[#111827] hover:bg-[#F5F6F8]"
                >
                  {savedFamilyToken ? 'Мой личный кабинет' : 'Войти в кабинет по ссылке'}
                </button>
                <div className="py-1">
                  <PWAInstallButton variant="cabinet" familyToken={savedFamilyToken} />
                </div>
                {(savedFamilyToken || activeView === 'parent') && onLogout && (
                  <button
                    type="button"
                    onClick={handleLogout}
                    className="inline-flex min-h-[44px] w-full cursor-pointer items-center gap-2 rounded-xl border border-[#E5E7EB] bg-[#F9FAFB] px-3 text-left text-sm font-medium text-[#991B1B] hover:bg-[#FEF2F2]"
                  >
                    <LogOut className="h-4 w-4" strokeWidth={1.75} />
                    <span>Выйти</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleLink('/master')}
                  className="min-h-[44px] w-full cursor-pointer rounded-xl bg-[#C86D2D] px-3 text-left text-sm font-medium text-white"
                >
                  Панель мастера
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </header>

      {/* Login-Only Modal (No registration here; includes "Forgot link?" -> Denis's phone) */}
      <AnimatePresence>
        {loginModalOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
            role="dialog"
            aria-modal="true"
            aria-label="Вход в личный кабинет"
            onClick={(e) => {
              if (e.target === e.currentTarget) {
                setLoginModalOpen(false);
              }
            }}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              className="w-full max-w-md rounded-2xl border border-[#E5E7EB] bg-white p-5 shadow-xl sm:p-6"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#FDF4ED] text-[#C86D2D]">
                    <KeyRound className="h-5 w-5" strokeWidth={1.75} />
                  </div>
                  <div>
                    <h2 className="font-display text-lg font-bold text-[#111827]">
                      Вход в личный кабинет
                    </h2>
                    <p className="text-xs text-[#6B7280]">
                      Вставьте персональную ссылку, полученную при записи
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setLoginModalOpen(false)}
                  aria-label="Закрыть окно входа"
                  className="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-[#E5E7EB] text-[#6B7280] hover:bg-[#F9FAFB]"
                >
                  <X className="h-4 w-4" strokeWidth={1.75} />
                </button>
              </div>

              <form onSubmit={handleLoginSubmit} className="mt-4 space-y-3">
                <div>
                  <label
                    htmlFor="modal-family-link-input"
                    className="block text-xs font-medium text-[#6B7280]"
                  >
                    Персональная ссылка (/lk/...) или код доступа
                  </label>
                  <input
                    id="modal-family-link-input"
                    type="text"
                    value={linkInput}
                    onChange={(e) => {
                      setLinkInput(e.target.value);
                      setLinkError(null);
                    }}
                    placeholder="Вставьте ссылку или код доступа"
                    className="mt-1.5 min-h-[44px] w-full rounded-xl border border-[#E5E7EB] bg-[#F9FAFB] px-3.5 text-sm text-[#111827] placeholder-[#9CA3AF] focus:border-[#C86D2D] focus:bg-white focus:outline-none"
                  />
                </div>

                {linkError && (
                  <p className="text-xs font-medium text-[#991B1B]" role="alert">
                    {linkError}
                  </p>
                )}

                <button
                  type="submit"
                  disabled={resolvingLink}
                  className="inline-flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#C86D2D] px-4 text-sm font-semibold text-white shadow-sm hover:bg-[#B05B20] disabled:opacity-60"
                >
                  <span>{resolvingLink ? 'Проверка ссылки...' : 'Войти в кабинет'}</span>
                  <ArrowRight className="h-4 w-4" strokeWidth={1.75} />
                </button>
              </form>

              <div className="mt-4 border-t border-[#F3F4F6] pt-3.5">
                <button
                  type="button"
                  onClick={() => setShowForgotHelp((prev) => !prev)}
                  className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-[#C86D2D] hover:underline"
                >
                  <HelpCircle className="h-3.5 w-3.5" strokeWidth={1.75} />
                  <span>Забыли ссылку для входа?</span>
                </button>

                {showForgotHelp && (
                  <div className="mt-2.5 rounded-xl border border-[#E5E7EB] bg-[#F9FAFB] p-3.5 text-xs">
                    <p className="leading-relaxed text-[#374151]">
                      Позвоните или напишите в мастерскую «Ясна» — мы найдём вашу персональную
                      ссылку в системе и отправим её вам лично:
                    </p>
                    <div className="mt-2.5 flex flex-wrap items-center gap-2">
                      <a
                        href="tel:+79124120005"
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[#C86D2D] px-3.5 font-semibold text-white hover:bg-[#B05B20] tabular-nums"
                      >
                        <Phone className="h-3.5 w-3.5" strokeWidth={1.75} />
                        <span>+7 (912) 412-00-05</span>
                      </a>
                      <a
                        href="https://t.me/denis_avimskiy"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex min-h-[38px] items-center rounded-xl border border-[#E5E7EB] bg-white px-3 font-semibold text-[#111827] hover:bg-[#F3F4F6]"
                      >
                        Написать в Telegram
                      </a>
                    </div>
                  </div>
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
};
