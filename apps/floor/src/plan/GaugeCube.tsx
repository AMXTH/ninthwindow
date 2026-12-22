import { useEffect, useId, useRef, useState, type PointerEvent } from 'react';

/*
 * The black 3D cube as a gauge: nine panes, one a window of the plan, filling with mint as its steps get done. A true
 * orthographic cube, so at rest (yaw 45, pitch 34.4) it matches the logo. Panes 1-3 are the top, 4-6 the left face, 7-9
 * the right.
 */
const H = 42.43;
const RAD = Math.PI / 180;
type P3 = [number, number, number];
const FACES: { k: 't' | 'l' | 'r'; w: number; p: (u: number, v: number) => P3 }[] = [
  { k: 't', w: 0, p: (u, v) => [-H + 2 * H * u, H, H - 2 * H * v] },
  { k: 'l', w: 3, p: (u, v) => [-H + 2 * H * u, -H + 2 * H * v, H] },
  { k: 'r', w: 6, p: (u, v) => [H, -H + 2 * H * v, H - 2 * H * u] },
];
const SHADE = { t: ['#4a4d54', '#26282d'], l: ['#303238', '#17181c'], r: ['#212328', '#0c0d0f'], m: ['#6ff0c0', '#27a878'] } as const;
export type Pose = { yaw: number; pitch: number };
/** Turned to show the face a window is on. */
export const poseFor = (i: number): Pose => (i < 3 ? { yaw: 45, pitch: 47 } : i < 6 ? { yaw: 27, pitch: 30 } : { yaw: 63, pitch: 30 });

/** `levels`: 0 to 1 for each window. `on`: the window ringed in white. `onPick`: a tap on a pane. */
export function GaugeCube({ levels, on = -1, pose, label, onPick }: {
  levels: number[]; on?: number; pose: Pose; label?: string; onPick?: (i: number) => void;
}) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '');
  const a = -pose.yaw * RAD, t = pose.pitch * RAD;
  const at = (f: (typeof FACES)[number], u: number, v: number) => {
    const [x, y, z] = f.p(u, v);
    const X = x * Math.cos(a) + z * Math.sin(a), Z = -x * Math.sin(a) + z * Math.cos(a);
    return `${(100 + X).toFixed(2)} ${(99 - y * Math.cos(t) + Z * Math.sin(t)).toFixed(2)}`;
  };
  const quad = (f: (typeof FACES)[number], u0: number, u1: number, v0: number, v1: number) => `M${at(f, u0, v0)}L${at(f, u1, v0)} ${at(f, u1, v1)} ${at(f, u0, v1)}z`;
  const V0 = 0.035, V1 = 0.965;
  return (
    <svg viewBox="16 18 168 164" className="pl-cube" {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}>
      <defs>
        {(Object.keys(SHADE) as (keyof typeof SHADE)[]).map((k) => (
          <linearGradient key={k} id={id + k} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor={SHADE[k][0]} /><stop offset="1" stopColor={SHADE[k][1]} /></linearGradient>
        ))}
        <radialGradient id={`${id}s`}><stop offset="0" stopColor="#000" stopOpacity=".38" /><stop offset="1" stopColor="#000" stopOpacity="0" /></radialGradient>
      </defs>
      <ellipse cx="102" cy="169" rx="68" ry="10" fill={`url(#${id}s)`} />
      {FACES.map((f) => (
        <g key={f.k}>
          <path d={quad(f, 0, 1, 0, 1)} fill={`url(#${id}${f.k})`} />
          {[0, 1, 2].map((i) => {
            const w = f.w + i, u0 = (i + 0.085) / 3, u1 = (i + 0.915) / 3, level = Math.max(0, Math.min(1, levels[w] ?? 0)), top = V0 + (V1 - V0) * level;
            return (
              <g key={i}>
                <path d={quad(f, u0, u1, V0, V1)} fill="#08090a" fillOpacity=".75" />
                {level > 0.004 && <path d={quad(f, u0, u1, V0, top)} fill={`url(#${id}m)`} stroke="#c9ffea" strokeWidth="1" />}
                {w === on && <path d={quad(f, u0 - 0.012, u1 + 0.012, 0.012, 0.988)} fill="none" stroke="#fff" strokeWidth="2.6" strokeLinejoin="round" />}
                {onPick && <path d={quad(f, i / 3, (i + 1) / 3, 0, 1)} fill="transparent" data-pane={w} onClick={() => onPick(w)} />}
              </g>
            );
          })}
          <path d={quad(f, 0, 1, 0, 1)} fill="none" stroke="#fff" strokeOpacity=".19" strokeWidth="1.2" strokeLinejoin="round" pointerEvents="none" />
        </g>
      ))}
    </svg>
  );
}

const still = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The cube you can turn: it glides to the window on show, follows a finger, and a tap picks a pane. */
export function TurningCube({ levels, at, onPick }: { levels: number[]; at: number; onPick: (i: number) => void }) {
  const [pose, setPose] = useState<Pose>(() => poseFor(at));
  const now = useRef(pose);
  now.current = pose;
  const raf = useRef(0);
  const drag = useRef<{ x: number; yaw: number; moved: boolean } | null>(null);
  const glide = (to: Pose) => {
    cancelAnimationFrame(raf.current);
    if (still()) { setPose(to); return; }
    const from = now.current, t0 = performance.now();
    const step = (t: number) => {
      const k = Math.max(0, Math.min(1, (t - t0) / 420)), e = 1 - (1 - k) ** 3;
      setPose({ yaw: from.yaw + (to.yaw - from.yaw) * e, pitch: from.pitch + (to.pitch - from.pitch) * e });
      if (k < 1) raf.current = requestAnimationFrame(step);
    };
    raf.current = requestAnimationFrame(step);
  };
  useEffect(() => { glide(poseFor(at)); return () => cancelAnimationFrame(raf.current); }, [at]);
  const end = () => { if (drag.current?.moved) glide(poseFor(at)); };
  return (
    <div className="pl-turn"
      onPointerDown={(e: PointerEvent) => { drag.current = { x: e.clientX, yaw: now.current.yaw, moved: false }; }}
      onPointerMove={(e: PointerEvent) => {
        const d = drag.current;
        if (!d || (e.pointerType === 'mouse' && e.buttons === 0)) return;
        const dx = e.clientX - d.x;
        if (Math.abs(dx) > 6) d.moved = true;
        if (d.moved) { cancelAnimationFrame(raf.current); setPose({ yaw: Math.max(8, Math.min(82, d.yaw - dx * 0.45)), pitch: now.current.pitch }); }
      }}
      onPointerUp={end} onPointerCancel={end} onPointerLeave={end}>
      <GaugeCube levels={levels} on={at} pose={pose} label="Progress in each window" onPick={(i) => { if (!drag.current?.moved) onPick(i); }} />
    </div>
  );
}
