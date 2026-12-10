import React, { useEffect, useState } from 'react';
import { ImageOff, X } from 'lucide-react';
import type { ImageSearchResult } from '../services/searchService';
import { toSafeHttpUrl } from '../utils/domainUtils';

interface ImageResultsGridProps {
  images: ImageSearchResult[];
}

export const ImageResultsGrid: React.FC<ImageResultsGridProps> = ({
  images,
}) => {
  const [selectedImage, setSelectedImage] = useState<ImageSearchResult | null>(
    null
  );
  const [failedIds, setFailedIds] = useState<Record<string, boolean>>({});
  const [modalImageFailed, setModalImageFailed] = useState(false);

  useEffect(() => {
    setFailedIds({});
  }, [images]);

  useEffect(() => {
    setModalImageFailed(false);
  }, [selectedImage]);

  useEffect(() => {
    if (!selectedImage) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectedImage(null);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [selectedImage]);

  return (
    <>
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4 py-2">
        {images.map((img) => {
          const failed = Boolean(failedIds[img.id]);
          return (
            <button
              key={img.id}
              type="button"
              onClick={() => setSelectedImage(img)}
              className="group text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 rounded-xl"
            >
              <div className="aspect-[4/3] w-full rounded-xl overflow-hidden bg-zinc-100 dark:bg-zinc-900 border border-zinc-200/80 dark:border-zinc-800 flex items-center justify-center">
                {failed || !toSafeHttpUrl(img.thumbUrl) ? (
                  <div className="flex flex-col items-center justify-center gap-1.5 text-zinc-400 p-3 text-center">
                    <ImageOff className="w-5 h-5" />
                    <span className="text-[11px] line-clamp-1">{img.title}</span>
                  </div>
                ) : (
                  <img
                    src={toSafeHttpUrl(img.thumbUrl)}
                    alt={img.title}
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    onError={() =>
                      setFailedIds((prev) => ({ ...prev, [img.id]: true }))
                    }
                    className="w-full h-full object-cover group-hover:scale-[1.02] transition-transform duration-200"
                  />
                )}
              </div>
              <div className="mt-1.5 px-0.5 space-y-0.5">
                <p className="text-[13px] font-medium text-zinc-800 dark:text-zinc-200 truncate group-hover:text-blue-600 dark:group-hover:text-blue-400">
                  {img.title}
                </p>
                <p className="text-[11.5px] font-mono text-zinc-500 dark:text-zinc-400 truncate">
                  {img.sourceDomain}
                </p>
              </div>
            </button>
          );
        })}
      </div>

      {selectedImage && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4"
          onClick={() => setSelectedImage(null)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="w-full max-w-3xl bg-white dark:bg-[#13161C] border border-zinc-200 dark:border-zinc-800 rounded-2xl overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                  {selectedImage.title}
                </h3>
                <p className="text-xs font-mono text-zinc-500 dark:text-zinc-400 truncate">
                  {selectedImage.sourceDomain}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedImage(null)}
                aria-label="Close image preview"
                className="w-8 h-8 rounded-lg flex items-center justify-center text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="bg-zinc-950 flex items-center justify-center max-h-[65vh] min-h-[240px] overflow-hidden p-4">
              {modalImageFailed ? (
                toSafeHttpUrl(selectedImage.thumbUrl) ? (
                  <img
                    src={toSafeHttpUrl(selectedImage.thumbUrl)}
                    alt={selectedImage.title}
                    referrerPolicy="no-referrer"
                    className="max-h-[60vh] w-auto object-contain rounded-lg"
                  />
                ) : (
                  <div className="flex flex-col items-center gap-2 text-zinc-400">
                    <ImageOff className="w-8 h-8" />
                    <span className="text-xs">Preview unavailable</span>
                  </div>
                )
              ) : toSafeHttpUrl(selectedImage.imageUrl) ? (
                <img
                  src={toSafeHttpUrl(selectedImage.imageUrl)}
                  alt={selectedImage.title}
                  referrerPolicy="no-referrer"
                  onError={() => setModalImageFailed(true)}
                  className="max-h-[60vh] w-auto object-contain rounded-lg"
                />
              ) : null}
            </div>

            <div className="px-5 py-3.5 flex items-center justify-between gap-3 border-t border-zinc-200 dark:border-zinc-800">
              <button
                type="button"
                onClick={() => setSelectedImage(null)}
                className="px-4 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 text-xs font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                Close
              </button>
              {toSafeHttpUrl(selectedImage.sourceUrl) && (
                <a
                  href={toSafeHttpUrl(selectedImage.sourceUrl)}
                  className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium"
                >
                  View Source Page
                </a>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
};
