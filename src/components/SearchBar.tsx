import React, { useEffect, useRef, useState } from 'react';
import { Clock, ExternalLink, Globe, Search, X } from 'lucide-react';
import { edgeEngine } from '../services/edgeEngine';
import { fetchLiveAutocompleteSuggestions } from '../services/searchService';
import { detectDirectWebInput } from '../utils/domainUtils';

interface SuggestionItem {
  text: string;
  subtitle?: string;
  type: 'url' | 'history' | 'site' | 'web';
}

interface SearchBarProps {
  value: string;
  onChange: (nextValue: string) => void;
  onSubmit: (queryText: string) => void;
  compact?: boolean;
  autoFocus?: boolean;
  placeholder?: string;
}

export const SearchBar: React.FC<SearchBarProps> = ({
  value,
  onChange,
  onSubmit,
  compact = false,
  autoFocus = false,
  placeholder = 'Search web, images, or .con domains...',
}) => {
  const [focused, setFocused] = useState(false);
  const [suggestions, setSuggestions] = useState<SuggestionItem[]>([]);
  const [activeIndex, setActiveIndex] = useState(-1);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!focused) return;

    const trimmed = value.trim();
    const directUrl = detectDirectWebInput(trimmed);
    const edgeSuggestions: SuggestionItem[] =
      edgeEngine.getAutocompleteSuggestions(value);
    const localItems: SuggestionItem[] =
      directUrl && !directUrl.isConDomain
        ? [
            {
              text: trimmed,
              subtitle: `Open ${directUrl.canonicalUrl} directly`,
              type: 'url',
            },
            ...edgeSuggestions,
          ]
        : edgeSuggestions;
    setSuggestions(localItems);
    setActiveIndex(-1);

    if (trimmed.length < 2) return;

    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void fetchLiveAutocompleteSuggestions(trimmed, controller.signal).then(
        (liveWords) => {
          if (controller.signal.aborted || liveWords.length === 0) return;

          const seen = new Set(localItems.map((s) => s.text.toLowerCase()));
          const merged: SuggestionItem[] = [...localItems];

          for (const word of liveWords) {
            const key = word.toLowerCase();
            if (!seen.has(key)) {
              seen.add(key);
              merged.push({ text: word, type: 'web' });
            }
            if (merged.length >= 8) break;
          }
          setSuggestions(merged);
        }
      );
    }, 180);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [value, focused]);

  useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setFocused(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  const showDropdown = focused && suggestions.length > 0;

  const handleSelectSuggestion = (text: string) => {
    onChange(text);
    setFocused(false);
    onSubmit(text);
  };

  const handleRemoveHistory = (
    e: React.MouseEvent<HTMLButtonElement>,
    text: string
  ) => {
    e.stopPropagation();
    edgeEngine.removeSearchHistoryItem(text);
    setSuggestions(edgeEngine.getAutocompleteSuggestions(value));
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!showDropdown) {
      if (e.key === 'Enter') {
        e.preventDefault();
        setFocused(false);
        onSubmit(value);
      }
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) =>
        prev < suggestions.length - 1 ? prev + 1 : 0
      );
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) =>
        prev > 0 ? prev - 1 : suggestions.length - 1
      );
    } else if (e.key === 'Escape') {
      setFocused(false);
      setActiveIndex(-1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const chosen =
        activeIndex >= 0 && suggestions[activeIndex]
          ? suggestions[activeIndex].text
          : value;
      onChange(chosen);
      setFocused(false);
      onSubmit(chosen);
    }
  };

  return (
    <div ref={containerRef} className="relative w-full">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setFocused(false);
          onSubmit(value);
        }}
        role="search"
        aria-label="Matore Search"
      >
        <div
          className={`flex items-center bg-white dark:bg-[#13161C] border transition-all duration-150 ${
            showDropdown
              ? 'rounded-t-[24px] rounded-b-none border-zinc-300 dark:border-zinc-700 shadow-lg shadow-zinc-900/5 dark:shadow-black/30'
              : 'rounded-full border-zinc-200 dark:border-zinc-800 hover:border-zinc-300 dark:hover:border-zinc-700 hover:shadow-sm'
          } ${
            focused && !showDropdown
              ? 'border-zinc-400 dark:border-zinc-600 shadow-md shadow-zinc-900/5 dark:shadow-black/30'
              : ''
          } ${compact ? 'h-11 px-4' : 'h-[52px] px-5'}`}
        >
          <Search
            className={`shrink-0 text-zinc-400 dark:text-zinc-500 ${
              compact ? 'w-4 h-4 mr-3' : 'w-[18px] h-[18px] mr-3.5'
            }`}
            aria-hidden="true"
          />

          <input
            ref={inputRef}
            type="text"
            value={value}
            autoFocus={autoFocus}
            onFocus={() => setFocused(true)}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={placeholder}
            aria-label="Search query"
            aria-autocomplete="list"
            aria-expanded={showDropdown}
            className={`w-full bg-transparent text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none ${
              compact ? 'text-[15px]' : 'text-[16px]'
            }`}
          />

          {value.length > 0 && (
            <button
              type="button"
              onClick={() => {
                onChange('');
                inputRef.current?.focus();
              }}
              aria-label="Clear search"
              className="inline-flex items-center justify-center w-9 h-9 -mr-1 rounded-full text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          )}

          <button
            type="submit"
            aria-label="Run search"
            className={`ml-1.5 inline-flex items-center justify-center rounded-full bg-blue-600 hover:bg-blue-700 text-white transition-colors shrink-0 ${
              compact ? 'w-8 h-8' : 'w-9 h-9'
            }`}
          >
            <Search className="w-4 h-4" />
          </button>
        </div>
      </form>

      {showDropdown && (
        <div
          role="listbox"
          className="absolute left-0 right-0 z-40 bg-white dark:bg-[#13161C] border border-t-0 border-zinc-300 dark:border-zinc-700 rounded-b-[24px] shadow-lg shadow-zinc-900/10 dark:shadow-black/40 pb-2 overflow-hidden"
        >
          <div className="mx-4 border-t border-zinc-100 dark:border-zinc-800/80 mb-1" />
          {suggestions.map((item, index) => {
            const isActive = index === activeIndex;
            return (
              <div
                key={`${item.type}_${item.text}`}
                role="option"
                aria-selected={isActive}
                onMouseDown={(e) => {
                  e.preventDefault();
                  handleSelectSuggestion(item.text);
                }}
                onMouseEnter={() => setActiveIndex(index)}
                className={`flex items-center justify-between gap-3 px-4 py-2.5 cursor-pointer transition-colors ${
                  isActive
                    ? 'bg-zinc-100 dark:bg-zinc-800/70'
                    : 'hover:bg-zinc-50 dark:hover:bg-zinc-800/40'
                }`}
              >
                <div className="flex items-center gap-3 min-w-0">
                  {item.type === 'url' ? (
                    <ExternalLink className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
                  ) : item.type === 'site' ? (
                    <Globe className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
                  ) : item.type === 'history' ? (
                    <Clock className="w-4 h-4 text-zinc-400 dark:text-zinc-500 shrink-0" />
                  ) : (
                    <Search className="w-4 h-4 text-zinc-400 dark:text-zinc-500 shrink-0" />
                  )}
                  <div className="min-w-0 flex items-baseline gap-2 truncate">
                    <span className="text-[14.5px] font-medium text-zinc-900 dark:text-zinc-100 truncate">
                      {item.text}
                    </span>
                    {item.subtitle && (
                      <span className="text-[13px] text-zinc-500 dark:text-zinc-400 truncate hidden sm:inline">
                        · {item.subtitle}
                      </span>
                    )}
                  </div>
                </div>

                {item.type === 'history' && (
                  <button
                    type="button"
                    onMouseDown={(e) => handleRemoveHistory(e, item.text)}
                    aria-label={`Remove ${item.text} from history`}
                    className="text-xs text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 px-2 py-1 rounded transition-colors shrink-0"
                  >
                    Remove
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
