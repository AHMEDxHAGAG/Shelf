import { useCallback, useEffect, useRef, type PointerEvent } from "react";
import { ChevronUp } from "lucide-react";

export function RoomJoystick({ onMove }: { onMove: (x: number, z: number) => void }) {
  const pointer = useRef<number | null>(null);
  const knob = useRef<HTMLSpanElement>(null);
  const stop = useCallback(() => {
    if (pointer.current === null) return;
    pointer.current = null;
    if (knob.current) knob.current.style.transform = "";
    onMove(0, 0);
  }, [onMove]);

  useEffect(() => {
    window.addEventListener("blur", stop);
    window.addEventListener("resize", stop);
    document.addEventListener("visibilitychange", stop);
    return () => {
      stop();
      window.removeEventListener("blur", stop);
      window.removeEventListener("resize", stop);
      document.removeEventListener("visibilitychange", stop);
    };
  }, [stop]);

  function move(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerId !== pointer.current) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - rect.left - rect.width / 2;
    const z = event.clientY - rect.top - rect.height / 2;
    const length = Math.hypot(x, z);
    const radius = rect.width * .32;
    const scale = Math.min(1, radius / (length || 1));
    if (knob.current) knob.current.style.transform = `translate(${x * scale}px, ${z * scale}px)`;
    // Keep thumb jitter at the origin from cancelling a tap-to-walk route.
    const speed = Math.min(1, Math.max(0, (length - 6) / Math.max(1, radius - 6)));
    onMove(speed * x / (length || 1), speed * z / (length || 1));
  }

  function release(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerId === pointer.current) stop();
  }

  return (
    <div className="room-joystick" role="group" aria-label="Movement joystick"
      onPointerDown={event => {
        if (pointer.current !== null || event.button !== 0) return;
        // A touch can be cancelled before React dispatches the press.
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          return;
        }
        pointer.current = event.pointerId;
        move(event);
      }}
      onPointerMove={move} onPointerUp={release}
      onLostPointerCapture={release} onPointerCancel={release}
      onContextMenu={event => event.preventDefault()}>
      {[0, 90, 180, 270].map(angle => (
        <ChevronUp key={angle} size={16} aria-hidden style={{ transform: `rotate(${angle}deg) translateY(-235%)` }} />
      ))}
      <span ref={knob} />
    </div>
  );
}
