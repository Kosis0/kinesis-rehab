import { useAccessibility } from './AccessibilityContext';

/**
 * Persistent endogenous spatial anchor rail for patients with left or right
 * hemispatial neglect. Uses calm high-contrast chevrons and zero rapid flashing
 * (WCAG 2.3.1 safe).
 */
export function HemineglectAnchor() {
  const { settings } = useAccessibility();
  if (settings.hemineglect === 'off') return null;

  const isLeft = settings.hemineglect === 'left';
  const arrowPath = isLeft ? 'M6 4l5 6-5 6' : 'M11 4l-5 6 5 6';

  return (
    <div
      className="hemineglect-rail"
      data-side={settings.hemineglect}
      aria-hidden="true"
      title={`Spatial anchor active on ${settings.hemineglect} edge`}
    >
      <svg viewBox="0 0 16 20" className="h-5 w-4" fill="none">
        <path
          d={arrowPath}
          stroke="currentColor"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>

      <div className="flex flex-col items-center gap-3">
        <span className="h-2 w-2 rounded-full bg-current opacity-85" />
        <span
          className="font-mono text-[10px] font-bold tracking-[0.22em] uppercase"
          style={{ writingMode: 'vertical-rl', transform: isLeft ? 'rotate(180deg)' : 'none' }}
        >
          {isLeft ? 'LOOK LEFT' : 'LOOK RIGHT'}
        </span>
        <span className="h-2 w-2 rounded-full bg-current opacity-85" />
      </div>

      <svg viewBox="0 0 16 20" className="h-5 w-4" fill="none">
        <path
          d={arrowPath}
          stroke="currentColor"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
}
