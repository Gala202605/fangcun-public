"use client";

import { useEffect, useRef } from "react";

// A small, bounded 2D canvas. Motion follows the pointer and goes idle when
// ripples settle; no WebGL, image downloads or continuous idle render loop.
export function RippleCanvas({ paused }: { paused: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext("2d");
    if (!context) return;
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    let width = 0, height = 0, frame = 0, lastPointer = 0;
    let ripples: { x: number; y: number; born: number; strength: number }[] = [];
    let disposed = false;
    const resize = () => {
      cancelAnimationFrame(frame); frame = 0;
      const bounds = canvas.getBoundingClientRect(); width = bounds.width; height = bounds.height;
      const ratio = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = width * ratio; canvas.height = height * ratio; context.setTransform(ratio, 0, 0, ratio, 0, 0);
      draw(performance.now());
    };
    function draw(now: number) {
      if (!context || disposed) return;
      context.clearRect(0, 0, width, height);
      ripples = ripples.filter((ripple) => now - ripple.born < 2400);
      // Quiet topographic contours give the resting page its own identity.
      for (let index = 0; index < 24; index++) {
        context.beginPath();
        for (let x = -20; x <= width + 20; x += 9) {
          let y = height * .58 + index * 19 + Math.sin(x / Math.max(width, 1) * 5.3 + index * .11) * (46 + index * 2.3);
          for (const ripple of ripples) {
            const age = (now - ripple.born) / 1000;
            const distance = Math.hypot(x - ripple.x, y - ripple.y);
            y += Math.sin(distance * .032 - age * 6.8) * Math.exp(-Math.abs(distance - age * 155) / 120) * (1 - age / 2.4) * ripple.strength;
          }
          if (x === -20) context.moveTo(x, y); else context.lineTo(x, y);
        }
        context.strokeStyle = `rgba(94,112,100,${.13 + index * .003})`; context.lineWidth = .8; context.stroke();
      }
      if (ripples.length && !paused && !media.matches && !document.hidden) frame = requestAnimationFrame(draw);
      else frame = 0;
    }
    function pointer(event: PointerEvent) {
      if (paused || media.matches || document.hidden) return;
      const now = performance.now();
      if (now - lastPointer < 85) return;
      lastPointer = now;
      const bounds = canvas!.getBoundingClientRect();
      if (event.clientY < bounds.top || event.clientY > bounds.bottom) return;
      ripples.push({ x: event.clientX - bounds.left, y: event.clientY - bounds.top, born: now, strength: event.type === "pointerdown" ? 28 : 17 });
      ripples = ripples.slice(-8);
      if (!frame) frame = requestAnimationFrame(draw);
    }
    function stop() { cancelAnimationFrame(frame); frame = 0; ripples = []; draw(performance.now()); }
    const observer = new ResizeObserver(resize); observer.observe(canvas);
    const surface = canvas.parentElement!;
    surface.addEventListener("pointermove", pointer); surface.addEventListener("pointerdown", pointer);
    document.addEventListener("visibilitychange", stop); media.addEventListener("change", stop);
    resize();
    return () => { disposed = true; cancelAnimationFrame(frame); observer.disconnect(); surface.removeEventListener("pointermove", pointer); surface.removeEventListener("pointerdown", pointer); document.removeEventListener("visibilitychange", stop); media.removeEventListener("change", stop); };
  }, [paused]);
  return <canvas className="ripple-canvas" ref={canvasRef} aria-hidden="true" />;
}
