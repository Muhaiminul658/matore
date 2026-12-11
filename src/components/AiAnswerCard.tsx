import React, { useState } from 'react';
import { Check, ChevronDown, ChevronUp, Copy, ExternalLink, Sparkles } from 'lucide-react';
import type { AiSearchAnswer } from '../services/aiSearchService';
import { toSafeHttpUrl } from '../utils/domainUtils';

interface AiAnswerCardProps {
  loading: boolean;
  answer: AiSearchAnswer | null;
  error: string | null;
  paused: boolean;
  onTogglePause: () => void;
}

export const AiAnswerCard: React.FC<AiAnswerCardProps> = ({
  loading,
  answer,
  error,
  paused,
  onTogglePause,
}) => {
  const [collapsed, setCollapsed] = useState(false);
  const [copied, setCopied] = useState(false);

  if (paused) {
    return null;
  }

  if (!loading && !answer && !error) {
    return null;
  }

  const handleCopy = () => {
    if (!answer || answer.lines.length === 0) return;
    navigator.clipboard
      ?.writeText(answer.lines.join('\n'))
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1800);
      })
      .catch(() => undefined);
  };

  return (
    <section
      aria-label="AI Overview"
      className="mb-5 rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/80 dark:bg-[#12161F] p-4 sm:p-5 transition-colors"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs font-semibold text-blue-700 dark:text-blue-400">
          <Sparkles className="w-4 h-4 shrink-0" />
          <span>AI Quick Answer</span>
          {answer?.cached && (
            <span className="font-normal text-zinc-500 dark:text-zinc-400">
              · Saved locally
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {answer && (
            <button
              type="button"
              onClick={handleCopy}
              aria-label="Copy AI answer"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 transition-colors"
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>Copy</span>
                </>
              )}
            </button>
          )}

          <button
            type="button"
            onClick={onTogglePause}
            title="Pause AI answers to save even more data"
            className="px-2 py-1 rounded-md text-[11px] font-medium text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 transition-colors"
          >
            Turn off AI
          </button>

          {answer && (
            <button
              type="button"
              onClick={() => setCollapsed((prev) => !prev)}
              aria-label={collapsed ? 'Expand AI answer' : 'Collapse AI answer'}
              className="inline-flex items-center justify-center w-6 h-6 rounded-md text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 transition-colors"
            >
              {collapsed ? (
                <ChevronDown className="w-3.5 h-3.5" />
              ) : (
                <ChevronUp className="w-3.5 h-3.5" />
              )}
            </button>
          )}
        </div>
      </div>

      {!collapsed && (
        <div className="mt-2.5">
          {loading ? (
            <div className="space-y-2 py-0.5 animate-pulse" aria-busy="true">
              <div className="h-3.5 w-full bg-zinc-200/80 dark:bg-zinc-800 rounded" />
              <div className="h-3.5 w-11/12 bg-zinc-200/70 dark:bg-zinc-800/80 rounded" />
              <div className="h-3.5 w-3/4 bg-zinc-200/60 dark:bg-zinc-800/70 rounded" />
            </div>
          ) : error ? (
            <p className="text-xs text-amber-700 dark:text-amber-300 leading-relaxed">
              {error}
            </p>
          ) : answer ? (
            <div className="space-y-3">
              <div className="space-y-1 text-[14.5px] leading-relaxed text-zinc-800 dark:text-zinc-200">
                {answer.lines.map((line, idx) => (
                  <p key={idx}>{line}</p>
                ))}
              </div>

              {answer.sources.length > 0 && (
                <div className="pt-2 border-t border-zinc-200/80 dark:border-zinc-800 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-zinc-500 dark:text-zinc-400">
                  <span>Checked:</span>
                  {answer.sources.map((src, idx) => {
                    const safeHref = src.url.startsWith('/hosted/')
                      ? src.url
                      : toSafeHttpUrl(src.url);
                    if (!safeHref) return null;
                    return (
                      <a
                        key={`${src.domain}-${idx}`}
                        href={safeHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={src.title || src.domain}
                        className="inline-flex items-center gap-1 font-mono text-zinc-700 dark:text-zinc-300 hover:text-blue-600 dark:hover:text-blue-400 underline underline-offset-2 decoration-zinc-300 dark:decoration-zinc-700 transition-colors"
                      >
                        <span>{src.domain}</span>
                        <ExternalLink className="w-3 h-3 shrink-0" />
                      </a>
                    );
                  })}
                </div>
              )}
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
};
