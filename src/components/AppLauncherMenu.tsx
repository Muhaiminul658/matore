import React, { useEffect, useRef, useState } from 'react';
import {
  Compass,
  Globe,
  Image as ImageIcon,
  LayoutGrid,
  Mail,
  Moon,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sun,
} from 'lucide-react';
import { useFirebase } from '../context/FirebaseContext';
import { useMatoreAccount } from '../context/MatoreAccountContext';

interface AppLauncherMenuProps {
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onNavigateHome: () => void;
  onBrowseConSites: () => void;
  onBrowseImages: () => void;
  onOpenMtail: () => void;
  onOpenWebmasterConsole: () => void;
}

export const AppLauncherMenu: React.FC<AppLauncherMenuProps> = ({
  theme,
  onToggleTheme,
  onNavigateHome,
  onBrowseConSites,
  onBrowseImages,
  onOpenMtail,
  onOpenWebmasterConsole,
}) => {
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const { syncingIndex, indexedCount, refreshEdgeIndex } = useFirebase();
  const { unreadInboxCount } = useMatoreAccount();

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    if (open) {
      document.addEventListener('mousedown', handleOutside);
      document.addEventListener('keydown', handleEsc);
    }
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [open]);

  const handleAction = (fn: () => void) => {
    setOpen(false);
    fn();
  };

  return (
    <div ref={menuRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-label="Open Matore apps menu"
        aria-expanded={open}
        aria-haspopup="menu"
        className={`inline-flex items-center justify-center w-10 h-10 rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
          open
            ? 'bg-zinc-200/80 dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100'
            : 'text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800/80'
        }`}
      >
        <LayoutGrid className="w-[19px] h-[19px]" />
      </button>

      {open && (
        <div
          role="menu"
          className="absolute right-0 mt-2 w-80 bg-white dark:bg-[#13161C] border border-zinc-200 dark:border-zinc-800 rounded-2xl shadow-xl shadow-zinc-900/10 dark:shadow-black/50 p-3 z-50"
        >
          <div className="px-2.5 pt-1 pb-2.5 border-b border-zinc-100 dark:border-zinc-800/80">
            <p className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Matore Apps
            </p>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 tabular-nums mt-0.5">
              {indexedCount} indexed local edge domains
            </p>
          </div>

          <div className="grid grid-cols-3 gap-1.5 py-2.5">
            <button
              type="button"
              role="menuitem"
              onClick={() => handleAction(onNavigateHome)}
              className="flex flex-col items-center justify-center gap-1.5 p-2.5 rounded-xl hover:bg-zinc-100 dark:hover:bg-zinc-800/70 transition-colors text-center"
            >
              <span className="w-9 h-9 rounded-lg bg-zinc-100 dark:bg-zinc-800 flex items-center justify-center text-zinc-700 dark:text-zinc-200">
                <Search className="w-4 h-4" />
              </span>
              <span className="text-xs font-medium text-zinc-700 dark:text-zinc-200 whitespace-nowrap">
                Search
              </span>
            </button>

            <button
              type="button"
              role="menuitem"
              onClick={() => handleAction(onOpenMtail)}
              className="flex flex-col items-center justify-center gap-1.5 p-2.5 rounded-xl hover:bg-zinc-100 dark:hover:bg-zinc-800/70 transition-colors text-center relative"
            >
              <span className="w-9 h-9 rounded-lg bg-blue-50 dark:bg-blue-950/50 flex items-center justify-center text-blue-600 dark:text-blue-400">
                <Mail className="w-4 h-4" />
              </span>
              <span className="text-xs font-medium text-zinc-700 dark:text-zinc-200 whitespace-nowrap">
                Mtail{unreadInboxCount > 0 ? ` (${unreadInboxCount})` : ''}
              </span>
            </button>

            <button
              type="button"
              role="menuitem"
              onClick={() => handleAction(onBrowseImages)}
              className="flex flex-col items-center justify-center gap-1.5 p-2.5 rounded-xl hover:bg-zinc-100 dark:hover:bg-zinc-800/70 transition-colors text-center"
            >
              <span className="w-9 h-9 rounded-lg bg-zinc-100 dark:bg-zinc-800 flex items-center justify-center text-zinc-700 dark:text-zinc-200">
                <ImageIcon className="w-4 h-4" />
              </span>
              <span className="text-xs font-medium text-zinc-700 dark:text-zinc-200 whitespace-nowrap">
                Images
              </span>
            </button>

            <button
              type="button"
              role="menuitem"
              onClick={() => handleAction(onBrowseConSites)}
              className="flex flex-col items-center justify-center gap-1.5 p-2.5 rounded-xl hover:bg-zinc-100 dark:hover:bg-zinc-800/70 transition-colors text-center"
            >
              <span className="w-9 h-9 rounded-lg bg-zinc-100 dark:bg-zinc-800 flex items-center justify-center text-zinc-700 dark:text-zinc-200">
                <Compass className="w-4 h-4" />
              </span>
              <span className="text-xs font-medium text-zinc-700 dark:text-zinc-200 whitespace-nowrap">
                .con Sites
              </span>
            </button>

            <button
              type="button"
              role="menuitem"
              onClick={() => handleAction(onToggleTheme)}
              className="flex flex-col items-center justify-center gap-1.5 p-2.5 rounded-xl hover:bg-zinc-100 dark:hover:bg-zinc-800/70 transition-colors text-center"
            >
              <span className="w-9 h-9 rounded-lg bg-zinc-100 dark:bg-zinc-800 flex items-center justify-center text-zinc-700 dark:text-zinc-200">
                {theme === 'dark' ? (
                  <Sun className="w-4 h-4" />
                ) : (
                  <Moon className="w-4 h-4" />
                )}
              </span>
              <span className="text-xs font-medium text-zinc-700 dark:text-zinc-200 whitespace-nowrap">
                {theme === 'dark' ? 'Light Mode' : 'Dark Mode'}
              </span>
            </button>

            <button
              type="button"
              role="menuitem"
              disabled={syncingIndex}
              onClick={() => void refreshEdgeIndex()}
              className="flex flex-col items-center justify-center gap-1.5 p-2.5 rounded-xl hover:bg-zinc-100 dark:hover:bg-zinc-800/70 transition-colors text-center disabled:opacity-60"
            >
              <span className="w-9 h-9 rounded-lg bg-zinc-100 dark:bg-zinc-800 flex items-center justify-center text-zinc-700 dark:text-zinc-200">
                <RefreshCw
                  className={`w-4 h-4 ${syncingIndex ? 'animate-spin' : ''}`}
                />
              </span>
              <span className="text-xs font-medium text-zinc-700 dark:text-zinc-200 whitespace-nowrap">
                Sync Edge
              </span>
            </button>
          </div>

          <div className="border-t border-zinc-100 dark:border-zinc-800/80 pt-2">
            <button
              type="button"
              role="menuitem"
              onClick={() => handleAction(onOpenWebmasterConsole)}
              className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl bg-zinc-50 dark:bg-zinc-800/50 hover:bg-blue-50 dark:hover:bg-blue-950/40 text-left transition-colors group"
            >
              <span className="w-8 h-8 rounded-lg bg-blue-600 text-white flex items-center justify-center shrink-0">
                <SlidersHorizontal className="w-4 h-4" />
              </span>
              <div className="min-w-0">
                <div className="text-[13.5px] font-semibold text-zinc-900 dark:text-zinc-100 group-hover:text-blue-700 dark:group-hover:text-blue-400 truncate">
                  Matore Webmaster Console
                </div>
                <div className="text-xs text-zinc-500 dark:text-zinc-400 truncate">
                  Manage .con, domains & subdomains
                </div>
              </div>
              <Globe className="w-4 h-4 text-zinc-400 ml-auto shrink-0" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
