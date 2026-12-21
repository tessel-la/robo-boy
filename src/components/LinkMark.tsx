/**
 * The link from the robo-boy logo: two dots joined by a bar. It always connects a cause to its effect
 * (a request to its result, a control to what it moves), so use it only where there is one.
 * Geometry from the tessel·la handbook's assets/logo/link-glyph.svg; drawn in the current text colour.
 */
export default function LinkMark({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 30 30" width="1em" height="1em" fill="currentColor" aria-hidden="true" focusable="false">
      <circle cx="6" cy="24" r="4.33" />
      <circle cx="24" cy="6" r="4.33" />
      <path d="M9.96 20.04 L20.04 9.96" stroke="currentColor" strokeWidth="3.14" />
    </svg>
  );
}
