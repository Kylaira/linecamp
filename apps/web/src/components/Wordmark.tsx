import { useId, type SVGProps } from "react";

const PATH =
  "M16 37H28V81H63C58.6 76.9 56 71.3 56 65C56 49.5 68.5 37 84 37H112V49H84C75.2 49 68 56.2 68 65S75.2 81 84 81H112V93H16Z";

/** One line that draws the L, then the C. `color` turns it blue as it goes; without it, it is one flat color. */
export function Wordmark({
  color,
  ...props
}: Omit<SVGProps<SVGSVGElement>, "color"> & { color?: boolean }) {
  const gradientId = useId();
  return (
    <svg {...props} viewBox="16 37 96 56" xmlns="http://www.w3.org/2000/svg">
      {color ? (
        <linearGradient
          id={gradientId}
          gradientUnits="userSpaceOnUse"
          x1="16"
          y1="93"
          x2="112"
          y2="37"
        >
          <stop offset=".34" stopColor="currentColor" />
          <stop offset=".62" stopColor="var(--color-mark-light)" />
          <stop offset="1" stopColor="var(--color-mark)" />
        </linearGradient>
      ) : null}
      <path d={PATH} fill={color ? `url(#${gradientId})` : "currentColor"} />
    </svg>
  );
}
