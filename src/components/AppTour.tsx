import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, ArrowRight, Sparkles, X } from 'lucide-react';

export const LS_TOUR_DONE_KEY = 'titiktemu_tour_done_v1';

interface TourStep {
  target: string;
  title: string;
  body: string;
}

const TOUR_STEPS: TourStep[] = [
  {
    target: 'search',
    title: 'Search Buildings & Rooms',
    body: 'Find any UNTAR building, classroom, library, or canteen here — or tap any building directly on the map to explore its floors.',
  },
  {
    target: 'view-toggle',
    title: 'Switch Between 2D & 3D',
    body: 'Toggle between flat 2D floor plans and interactive 3D cutaway views to look straight inside Floor 1, Floor 2, and beyond.',
  },
  {
    target: 'friends-tab',
    title: 'Campus Friends (Privacy First)',
    body: 'See which building your friends are in. Location sharing is off by default and always under your control.',
  },
  {
    target: 'map-controls',
    title: 'Locate & Zoom Controls',
    body: 'Center the map on your location or zoom in and out to inspect indoor rooms and walking routes.',
  },
  {
    target: 'tour-help',
    title: 'Need This Guide Again?',
    body: 'Tap this small "i" button anytime to replay this quick step-by-step tour.',
  },
];

interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
}

function findVisibleTarget(targetName: string): Rect | null {
  const nodes = document.querySelectorAll<HTMLElement>(
    `[data-tour="${targetName}"]`
  );
  for (const el of nodes) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      return { top: r.top, left: r.left, width: r.width, height: r.height };
    }
  }
  return null;
}

interface AppTourProps {
  open: boolean;
  onClose: () => void;
}

export function AppTour({ open, onClose }: AppTourProps) {
  const [stepIdx, setStepIdx] = useState(0);
  const [rect, setRect] = useState<Rect | null>(null);

  // Filter steps whose target element is currently visible on this viewport
  const [activeSteps, setActiveSteps] = useState<TourStep[]>(TOUR_STEPS);

  const measure = useCallback(() => {
    const visible = TOUR_STEPS.filter((s) => findVisibleTarget(s.target) !== null);
    const list = visible.length > 0 ? visible : TOUR_STEPS;
    setActiveSteps(list);
    setStepIdx((prev) => {
      const clamped = Math.min(prev, list.length - 1);
      setRect(findVisibleTarget(list[clamped].target));
      return clamped;
    });
  }, []);

  useEffect(() => {
    if (!open) return;
    setStepIdx(0);
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [open, measure]);

  useEffect(() => {
    if (!open) return;
    const step = activeSteps[stepIdx];
    if (step) {
      setRect(findVisibleTarget(step.target));
    }
  }, [open, stepIdx, activeSteps]);

  const finishTour = useCallback(() => {
    try {
      window.localStorage.setItem(LS_TOUR_DONE_KEY, '1');
    } catch {
      // Ignore storage errors
    }
    onClose();
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        finishTour();
      } else if (e.key === 'ArrowRight' || e.key === 'Enter') {
        e.preventDefault();
        if (stepIdx < activeSteps.length - 1) setStepIdx((i) => i + 1);
        else finishTour();
      } else if (e.key === 'ArrowLeft' && stepIdx > 0) {
        e.preventDefault();
        setStepIdx((i) => i - 1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, stepIdx, activeSteps.length, finishTour]);

  if (!open) return null;

  const step = activeSteps[stepIdx] ?? activeSteps[0];
  const isLast = stepIdx === activeSteps.length - 1;

  // Compute safe popover card position near the highlighted target
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 768;
  const cardW = Math.min(312, vw - 24);
  const cardH = 196;
  const pad = 12;

  let cardTop = Math.max(pad, (vh - cardH) / 2);
  let cardLeft = Math.max(pad, (vw - cardW) / 2);

  if (rect) {
    const spaceBelow = vh - (rect.top + rect.height);
    const spaceAbove = rect.top;
    const spaceLeft = rect.left;
    const spaceRight = vw - (rect.left + rect.width);

    if (spaceBelow >= cardH + 20) {
      cardTop = rect.top + rect.height + 14;
      cardLeft = rect.left + rect.width / 2 - cardW / 2;
    } else if (spaceAbove >= cardH + 20) {
      cardTop = rect.top - cardH - 14;
      cardLeft = rect.left + rect.width / 2 - cardW / 2;
    } else if (spaceLeft >= cardW + 20) {
      cardLeft = rect.left - cardW - 14;
      cardTop = rect.top + rect.height / 2 - cardH / 2;
    } else if (spaceRight >= cardW + 20) {
      cardLeft = rect.left + rect.width + 14;
      cardTop = rect.top + rect.height / 2 - cardH / 2;
    }

    cardLeft = Math.max(pad, Math.min(vw - cardW - pad, cardLeft));
    cardTop = Math.max(pad, Math.min(vh - cardH - pad, cardTop));
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Campus map quick tour"
      className="fixed inset-0 z-50"
    >
      {/* Backdrop click closes tour */}
      <div
        onClick={finishTour}
        className="absolute inset-0"
        aria-hidden="true"
      />

      {/* Glowing spotlight cutout around the real button */}
      {rect ? (
        <div
          className="pointer-events-none fixed rounded-[18px] ring-2 ring-primary transition-all duration-200"
          style={{
            top: rect.top - 6,
            left: rect.left - 6,
            width: rect.width + 12,
            height: rect.height + 12,
            boxShadow: '0 0 0 9999px rgba(20, 32, 28, 0.56)',
          }}
        />
      ) : (
        <div className="pointer-events-none fixed inset-0 bg-[#14201C]/55" />
      )}

      {/* Floating Guide Card */}
      <div
        className="fixed z-10 flex flex-col gap-3 rounded-card bg-white p-4 shadow-soft transition-all duration-200"
        style={{
          top: cardTop,
          left: cardLeft,
          width: cardW,
        }}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-mint text-[#156A4D]">
              <Sparkles size={13} strokeWidth={2.2} />
            </span>
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#156A4D]">
              Step {stepIdx + 1} of {activeSteps.length}
            </span>
          </div>
          <button
            type="button"
            onClick={finishTour}
            aria-label="Close guide"
            className="-mr-1 -mt-1 flex h-7 w-7 items-center justify-center rounded-full text-muted hover:bg-[#F4F8F6] hover:text-ink"
          >
            <X size={15} strokeWidth={2} />
          </button>
        </div>

        <div>
          <h3 className="text-sm font-bold text-ink">{step.title}</h3>
          <p className="mt-1 text-xs font-medium leading-relaxed text-muted">
            {step.body}
          </p>
        </div>

        {/* Dots + Navigation */}
        <div className="flex items-center justify-between gap-2 pt-1">
          <button
            type="button"
            onClick={finishTour}
            className="text-xs font-semibold text-muted hover:text-ink"
          >
            Skip
          </button>

          <div className="flex items-center gap-1.5">
            {stepIdx > 0 && (
              <button
                type="button"
                onClick={() => setStepIdx((i) => i - 1)}
                className="inline-flex h-8 items-center gap-1 rounded-full bg-[#EEF1F0] px-2.5 text-xs font-bold text-ink hover:bg-[#E2E7E5]"
              >
                <ArrowLeft size={13} />
                <span>Back</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                if (isLast) finishTour();
                else setStepIdx((i) => i + 1);
              }}
              className="inline-flex h-8 items-center gap-1 rounded-full bg-primary px-3.5 text-xs font-bold text-white hover:bg-[#25be89]"
            >
              <span>{isLast ? 'Got it!' : 'Next'}</span>
              {!isLast && <ArrowRight size={13} />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function shouldAutoShowTour(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(LS_TOUR_DONE_KEY) !== '1';
  } catch {
    return false;
  }
}
