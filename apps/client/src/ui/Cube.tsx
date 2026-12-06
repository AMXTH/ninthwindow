import { useId } from 'react';

/*
 * The NinthWindow cube: nine strips, one lit mint pane. Geometry copied from the approved
 * docs/spec/mockups/cubes.html — top (100,30)(160,64)(100,98)(40,64); left (40,64)(100,98)(100,168)(40,134);
 * right (100,98)(160,64)(160,134)(100,168). Variant "pearl" (C · Pearl cube) is the hero art; "line"
 * (B · Line drawing) is the logo mark and, in white on ink, the app icon.
 */
export const CUBE_VIEWBOX = '20 20 160 160';
export const CUBE_STRIPS = 'M60 75.3 120 41.3M80 86.7 140 52.7M60 75.3v70M80 86.7v70M120 86.7v70M140 75.3v70';
export const CUBE_LIT = 'M141.8 74.3 158.2 65v67.9l-16.4 9.4z';
export const CUBE_OUTLINE = 'M100 30 160 64v70l-60 34-60-34V64z';

const PEARL = {
  top: ['#ffffff', '#eef0f3'],
  left: ['#e9ebef', '#d7dae0'],
  right: ['#d4d8de', '#c2c7cf'],
  seam: '#b3b8c1',
  rim: 0.9,
} as const;

type Props = {
  variant?: 'pearl' | 'line';
  size?: number;
  /** Line variant only: stroke colour and width (in cube units; the 160-unit viewBox). */
  stroke?: string;
  strokeWidth?: number;
  title?: string;
  className?: string;
};

export function Cube({ variant = 'pearl', size = 160, stroke = '#141518', strokeWidth = 4.5, title, className }: Props) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '');
  const a11y = title ? { role: 'img', 'aria-label': title } : { 'aria-hidden': true };
  if (variant === 'line') {
    return (
      <svg viewBox={CUBE_VIEWBOX} width={size} height={size} className={className} {...a11y}>
        <path d={CUBE_LIT} fill="#3ccf9a" />
        <g fill="none" stroke={stroke} strokeWidth={strokeWidth} strokeLinejoin="round" strokeLinecap="round">
          <path d={CUBE_OUTLINE} />
          <path d="M40 64 100 98 160 64M100 98v70" />
          <path d={CUBE_STRIPS} strokeWidth={strokeWidth * 0.75} />
        </g>
      </svg>
    );
  }
  const g = (key: 'top' | 'left' | 'right') => (
    <linearGradient id={`${key}${id}`} x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stopColor={PEARL[key][0]} />
      <stop offset="1" stopColor={PEARL[key][1]} />
    </linearGradient>
  );
  return (
    <svg viewBox={CUBE_VIEWBOX} width={size} height={size} className={className} {...a11y}>
      <defs>
        {g('top')}{g('left')}{g('right')}
        <clipPath id={`clip${id}`}><path d="M160 64 100 98v70l60-34z" /></clipPath>
      </defs>
      <ellipse cx="100" cy="172" rx="52" ry="6" fill="#000" opacity=".12" />
      <path d="M100 30 160 64 100 98 40 64z" fill={`url(#top${id})`} />
      <path d="M40 64 100 98v70L40 134z" fill={`url(#left${id})`} />
      <path d="M160 64 100 98v70l60-34z" fill={`url(#right${id})`} />
      <path d="M100 31.5 158 64.5" stroke="#fff" strokeOpacity={PEARL.rim} strokeWidth="1.5" />
      <path d={CUBE_STRIPS} stroke={PEARL.seam} strokeWidth="3" />
      <ellipse clipPath={`url(#clip${id})`} cx="152" cy="105" rx="34" ry="46" fill="#3ccf9a" opacity=".22" />
      <path d={CUBE_LIT} fill="#3ccf9a" />
      <path d={CUBE_LIT} fill="none" stroke="#c9ffea" strokeWidth="1.5" opacity=".9" />
    </svg>
  );
}
