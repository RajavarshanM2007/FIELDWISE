import { useEffect, useRef } from 'react';

/**
 * Fixed winter backdrop: sky gradient (CSS), distant snowy ridgelines (SVG, tiny scroll parallax), drifting fog,
 * and a light snowfall on a canvas. Decorative only (aria-hidden), never intercepts input, and every moving part
 * is disabled under prefers-reduced-motion (a static sprinkle is drawn once instead).
 */
export default function Atmosphere() {
  const cv = useRef<HTMLCanvasElement>(null);
  const far = useRef<SVGSVGElement>(null);
  const near = useRef<SVGSVGElement>(null);

  useEffect(() => {
    const canvas = cv.current; if (!canvas) return;
    const ctx = canvas.getContext('2d'); if (!ctx) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let w = 0, h = 0, raf = 0, last = 0;
    type Flake = { x: number; y: number; r: number; v: number; d: number; p: number };
    let flakes: Flake[] = [];
    const seed = () => {
      const n = Math.min(110, Math.round((w * h) / 17000));
      flakes = Array.from({ length: n }, () => {
        const z = Math.random(); // depth: far flakes are small, slow, faint
        return { x: Math.random() * w, y: Math.random() * h, r: 0.6 + z * 1.7, v: 8 + z * 26, d: (Math.random() - 0.5) * 10, p: Math.random() * 6.28 };
      });
    };
    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = window.innerWidth; h = window.innerHeight;
      canvas.width = w * dpr; canvas.height = h * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); seed();
      if (reduce) draw(0);
    };
    const draw = (dt: number) => {
      ctx.clearRect(0, 0, w, h);
      for (const f of flakes) {
        f.p += dt * 0.6; f.y += f.v * dt; f.x += (f.d + Math.sin(f.p) * 6) * dt;
        if (f.y > h + 4) { f.y = -4; f.x = Math.random() * w; }
        if (f.x > w + 4) f.x = -4; else if (f.x < -4) f.x = w + 4;
        ctx.globalAlpha = 0.18 + f.r * 0.17; ctx.fillStyle = '#eaf4ff';
        ctx.beginPath(); ctx.arc(f.x, f.y, f.r, 0, 6.283); ctx.fill();
      }
    };
    const loop = (ts: number) => {
      raf = requestAnimationFrame(loop);
      if (document.hidden || ts - last < 33) return; // ~30 fps is plenty for snow, and keeps CPU use low
      draw(Math.min(0.1, (ts - last) / 1000)); last = ts;
    };
    resize();
    window.addEventListener('resize', resize);
    if (!reduce) raf = requestAnimationFrame(loop);

    let ticking = false;
    const onScroll = () => {
      if (reduce || ticking) return; ticking = true;
      requestAnimationFrame(() => {
        const y = Math.min(window.scrollY, 1600);
        if (far.current) far.current.style.transform = `translateY(${y * 0.03}px)`;
        if (near.current) near.current.style.transform = `translateY(${y * 0.07}px)`;
        ticking = false;
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => { cancelAnimationFrame(raf); window.removeEventListener('resize', resize); window.removeEventListener('scroll', onScroll); };
  }, []);

  return (
    <div className="atmo" aria-hidden>
      <svg ref={far} className="range" viewBox="0 0 1600 360" preserveAspectRatio="none" style={{ height: '46vh', opacity: 0.55 }}>
        <defs><linearGradient id="rf" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#7fa6d6" stopOpacity=".55" /><stop offset="1" stopColor="#0d2040" stopOpacity="0" /></linearGradient></defs>
        <path fill="url(#rf)" d="M0 250 L120 190 L210 228 L330 130 L430 210 L520 165 L650 245 L770 120 L880 215 L980 172 L1100 236 L1230 140 L1340 205 L1450 160 L1600 230 L1600 360 L0 360Z" />
      </svg>
      <div className="fog f1" />
      <svg ref={near} className="range" viewBox="0 0 1600 300" preserveAspectRatio="none" style={{ height: '30vh', opacity: 0.8 }}>
        <defs><linearGradient id="rn" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#2a4673" stopOpacity=".75" /><stop offset="1" stopColor="#081326" stopOpacity="1" /></linearGradient></defs>
        <path fill="url(#rn)" d="M0 210 L90 170 L170 205 L280 120 L360 188 L470 150 L560 215 L690 110 L790 190 L900 160 L1010 220 L1130 135 L1230 195 L1350 150 L1460 205 L1600 165 L1600 300 L0 300Z" />
        <path fill="#dbeaff" opacity=".22" d="M280 120 L255 150 L275 143 L292 158 L305 140Z M690 110 L664 142 L686 134 L703 150 L716 131Z M1130 135 L1108 164 L1127 157 L1143 171 L1154 153Z" />
      </svg>
      <div className="fog f2" />
      <div className="veil" />
      <canvas ref={cv} />
    </div>
  );
}
