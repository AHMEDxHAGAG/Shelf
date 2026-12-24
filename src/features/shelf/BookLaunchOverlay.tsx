import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { animate } from "motion";
import type { BookLaunchOrigin } from "./types";

interface BookLaunchOverlayProps {
  origin: BookLaunchOrigin | null;
  reducedMotion: boolean;
  onDone: () => void;
}

interface StageRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

function measureDestination(): StageRect {
  const targetEl =
    document.querySelector("[data-book-stage-target]") ??
    document.querySelector(".book-stage-face");
  if (targetEl) {
    const rect = targetEl.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      return {
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
      };
    }
  }

  const viewportWidth = window.innerWidth || 1280;
  const compact = viewportWidth < 640;
  const width = compact ? 160 : 176;
  const height = compact ? 224 : 248;
  const left = compact
    ? Math.max(24, Math.round((viewportWidth - width) / 2))
    : viewportWidth >= 1280
      ? Math.round(
          (viewportWidth - Math.min(viewportWidth, 1760)) / 2 +
            Math.min(viewportWidth, 1760) -
            248,
        )
      : Math.max(24, Math.round((viewportWidth - Math.min(viewportWidth, 1760)) / 2 + 48));
  const top = compact ? 184 : 200;
  return { left, top, width, height };
}

export function BookLaunchOverlay({ origin, reducedMotion, onDone }: BookLaunchOverlayProps) {
  const canAnimate = Boolean(
    origin && !reducedMotion && origin.rect.width > 0 && origin.rect.height > 0,
  );
  const [target, setTarget] = useState<StageRect | null>(null);
  const [imageFailed, setImageFailed] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);
  const finishedRef = useRef(false);

  useEffect(() => {
    if (origin && !canAnimate) {
      onDone();
    }
  }, [canAnimate, onDone, origin]);

  useLayoutEffect(() => {
    finishedRef.current = false;
    setImageFailed(false);
    if (!canAnimate) {
      setTarget(null);
      return;
    }
    setTarget(measureDestination());
  }, [canAnimate, origin]);

  useLayoutEffect(() => {
    if (!canAnimate || !origin || !target) return;
    const node = cardRef.current;
    if (!node) return;

    // FLIP morph: start exactly on the clicked spine's rect, settle exactly
    // on the destination stage rect. No rotation swing — the squeezed cover
    // reads as the spine, then opens into the face as it widens.
    const clamp = (value: number, min: number, max: number) =>
      Math.max(min, Math.min(max, value));
    const scaleX = clamp(origin.rect.width / target.width, 0.08, 1.25);
    const scaleY = clamp(origin.rect.height / target.height, 0.3, 1.6);

    const fromTransform = `translate3d(${origin.rect.left}px, ${origin.rect.top}px, 0) scale(${scaleX}, ${scaleY})`;
    const toTransform = `translate3d(${target.left}px, ${target.top}px, 0) scale(1, 1)`;

    node.style.transform = fromTransform;
    node.style.opacity = "1";

    document.documentElement.setAttribute("data-book-launching", "true");

    let cancelled = false;
    const revealTarget = () => {
      document.documentElement.removeAttribute("data-book-launching");
    };
    const finish = () => {
      revealTarget();
      if (!cancelled && !finishedRef.current) {
        finishedRef.current = true;
        onDone();
      }
    };

    const revealTimer = window.setTimeout(revealTarget, 380);
    const controls = animate(
      [
        [
          node,
          { transform: [fromTransform, toTransform] },
          { duration: 0.38, ease: [0.22, 1, 0.36, 1] },
        ],
        [
          node,
          { transform: toTransform, opacity: [1, 0] },
          { duration: 0.13, ease: "easeOut" },
        ],
      ],
      { onComplete: finish },
    );

    const safetyTimer = window.setTimeout(finish, 700);
    return () => {
      cancelled = true;
      window.clearTimeout(revealTimer);
      window.clearTimeout(safetyTimer);
      controls.stop();
      document.documentElement.removeAttribute("data-book-launching");
    };
  }, [canAnimate, onDone, origin, target]);

  if (!canAnimate || !origin || !target) return null;

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-50 overflow-hidden"
    >
      <div
        ref={cardRef}
        key={`${origin.book.id}-${origin.rect.left}-${origin.rect.top}`}
        style={{
          position: "fixed",
          top: 0,
          left: 0,
          width: target.width,
          height: target.height,
          transformOrigin: "top left",
          transformStyle: "preserve-3d",
          willChange: "transform, opacity",
        }}
      >
        {/* Left cloth spine edge glimpsed during opening swing */}
        <span
          style={{
            position: "absolute",
            top: 0,
            bottom: 0,
            left: 0,
            width: 18,
            background: `linear-gradient(90deg, rgba(12,7,5,0.48), rgba(255,248,232,0.18) 25%, rgba(12,7,5,0.34)), ${origin.cloth}`,
            borderRadius: "3px 0 0 3px",
            transformOrigin: "left center",
            transform: "rotateY(-90deg)",
          }}
        />

        {/* Hardcover front face */}
        <span
          style={{
            position: "relative",
            display: "block",
            width: "100%",
            height: "100%",
            overflow: "hidden",
            borderRadius: "3px 6px 6px 3px",
            color: origin.ink,
            background: `repeating-linear-gradient(0deg, rgba(255,255,255,0.045) 0 1px, transparent 1px 3px), linear-gradient(100deg, rgba(16,9,6,0.32), transparent 28%, rgba(255,255,255,0.08)), ${origin.cloth}`,
            boxShadow:
              "inset -1px 0 0 rgba(255,255,255,0.22), inset 0 1px 0 rgba(255,255,255,0.3), 0 24px 44px -14px rgba(24,18,12,0.44), 0 8px 18px -6px rgba(24,18,12,0.28)",
          }}
        >
          <span
            style={{
              position: "absolute",
              inset: 10,
              display: "flex",
              flexDirection: "column",
              justifyContent: "space-between",
              gap: 8,
              overflow: "hidden",
              padding: "14px 8px 16px",
              border: "1px solid color-mix(in srgb, currentColor 45%, transparent)",
              textAlign: "center",
              fontFamily: "var(--font-serif)",
              fontSize: 16,
              fontWeight: 600,
              lineHeight: 1.18,
            }}
          >
            <bdi
              style={{
                display: "-webkit-box",
                overflow: "hidden",
                WebkitBoxOrient: "vertical",
                WebkitLineClamp: 4,
              }}
            >
              {origin.book.title}
            </bdi>
            <small
              style={{
                fontFamily: "var(--font-sans)",
                fontSize: 9,
                fontWeight: 600,
                letterSpacing: "0.08em",
                textTransform: "uppercase",
                opacity: 0.84,
              }}
            >
              <bdi>{origin.book.author}</bdi>
            </small>
          </span>

          {origin.book.cover?.public_url && !imageFailed && (
            <img
              src={origin.book.cover.public_url}
              alt=""
              draggable={false}
              referrerPolicy="no-referrer"
              onError={() => setImageFailed(true)}
              style={{
                position: "absolute",
                inset: 0,
                width: "100%",
                height: "100%",
                objectFit: "cover",
                objectPosition: "center",
              }}
            />
          )}

          {/* Spine hinge crease + studio sheen */}
          <span
            style={{
              position: "absolute",
              inset: 0,
              borderRadius: "inherit",
              background:
                "linear-gradient(90deg, rgba(0,0,0,0.32) 0%, rgba(255,255,255,0.2) 2.5%, rgba(0,0,0,0.22) 5%, rgba(255,255,255,0.08) 7%, transparent 13%, transparent 93%, rgba(0,0,0,0.14) 100%)",
            }}
          />
        </span>

        {/* Cream paper fore-edge */}
        <span
          style={{
            position: "absolute",
            top: 4,
            bottom: 4,
            right: -10,
            width: 11,
            borderRadius: "0 3px 3px 0",
            background:
              "linear-gradient(180deg, rgba(0,0,0,0.16), transparent 12%, transparent 88%, rgba(0,0,0,0.2)), repeating-linear-gradient(90deg, #ede4d1 0 1px, #d9cdb4 1px 2px, #f7f1e3 2px 3px)",
            boxShadow:
              "inset 2px 0 3px rgba(36,26,16,0.24), 2px 1px 0 #3a2e25, 4px 10px 18px -6px rgba(24,18,12,0.35)",
          }}
        />
      </div>
    </div>
  );
}
