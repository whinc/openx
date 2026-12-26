// Full-screen image viewer: clicking an image on the page opens it over a dim
// backdrop, where it can be zoomed with the wheel, pinch or buttons and
// dragged to pan. ui-sdk owns the modal, focus trap, Escape and returning focus.

import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import {
  createDialogController,
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogTitle,
} from "@ui-sdk/react/dialog";
import { t } from "../i18n.ts";

interface LightboxImage {
  src: string;
  name: string;
}

interface ViewState {
  zoom: number;
  x: number;
  y: number;
}

const MIN_ZOOM = 1;
const MAX_ZOOM = 8;
const lightbox = createDialogController<LightboxImage>();
let opener: HTMLElement | null = null;

function CloseIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
      <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" />
    </svg>
  );
}

function MinusIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
      <path d="M3.5 8h9" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
      <path d="M8 3.5v9M3.5 8h9" />
    </svg>
  );
}

function clampZoom(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

/** Keep the zoomed image covering the stage without letting it drift away. */
function clampView(next: ViewState, stage: HTMLElement, img: HTMLImageElement): ViewState {
  if (next.zoom <= 1) return { zoom: 1, x: 0, y: 0 };
  const sw = stage.clientWidth;
  const sh = stage.clientHeight;
  const nw = img.naturalWidth || sw;
  const nh = img.naturalHeight || sh;
  if (sw === 0 || sh === 0) return next;
  const fit = Math.min(sw / nw, sh / nh);
  const maxX = Math.max(0, (nw * fit * next.zoom - sw) / 2);
  const maxY = Math.max(0, (nh * fit * next.zoom - sh) / 2);
  return {
    zoom: next.zoom,
    x: Math.min(maxX, Math.max(-maxX, next.x)),
    y: Math.min(maxY, Math.max(-maxY, next.y)),
  };
}

function LightboxBody({ image }: { image: LightboxImage }) {
  const [view, setView] = useState<ViewState>({ zoom: 1, x: 0, y: 0 });
  const viewRef = useRef(view);
  viewRef.current = view;
  const stageRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const pointers = useRef(new Map<string, { x: number; y: number }>());
  const drag = useRef<{ id: string; startX: number; startY: number; baseX: number; baseY: number } | null>(null);
  const pinch = useRef<{ dist: number; midX: number; midY: number; zoom: number; x: number; y: number } | null>(null);

  const start = (id: string, clientX: number, clientY: number): void => {
    pointers.current.set(id, { x: clientX, y: clientY });
    if (pointers.current.size === 1) {
      const current = viewRef.current;
      drag.current = { id, startX: clientX, startY: clientY, baseX: current.x, baseY: current.y };
    } else if (pointers.current.size === 2) {
      drag.current = null;
      const [a, b] = [...pointers.current.values()];
      const current = viewRef.current;
      pinch.current = {
        dist: Math.hypot(a!.x - b!.x, a!.y - b!.y),
        midX: (a!.x + b!.x) / 2,
        midY: (a!.y + b!.y) / 2,
        zoom: current.zoom,
        x: current.x,
        y: current.y,
      };
    }
  };

  const move = (id: string, clientX: number, clientY: number): void => {
    const stage = stageRef.current;
    const img = imgRef.current;
    const pointer = pointers.current.get(id);
    if (stage === null || img === null || pointer === undefined) return;
    pointer.x = clientX;
    pointer.y = clientY;
    if (pointers.current.size >= 2 && pinch.current !== null) {
      const [a, b] = [...pointers.current.values()];
      const initial = pinch.current;
      if (a === undefined || b === undefined || initial.dist === 0) return;
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const zoom = clampZoom(initial.zoom * (dist / initial.dist));
      const rect = stage.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const ratio = zoom / initial.zoom;
      const midX = (a.x + b.x) / 2;
      const midY = (a.y + b.y) / 2;
      const x = midX - cx - (initial.midX - cx - initial.x) * ratio;
      const y = midY - cy - (initial.midY - cy - initial.y) * ratio;
      setView(clampView({ zoom, x, y }, stage, img));
      return;
    }
    const active = drag.current;
    const current = viewRef.current;
    if (active === null || active.id !== id || current.zoom <= 1) return;
    setView(
      clampView(
        {
          zoom: current.zoom,
          x: active.baseX + (clientX - active.startX),
          y: active.baseY + (clientY - active.startY),
        },
        stage,
        img,
      ),
    );
  };

  const end = (id: string): void => {
    pointers.current.delete(id);
    if (drag.current?.id === id) drag.current = null;
    if (pointers.current.size < 2) pinch.current = null;
    if (pointers.current.size === 1) {
      const [remainingId, point] = [...pointers.current.entries()][0]!;
      const current = viewRef.current;
      drag.current = { id: remainingId, startX: point.x, startY: point.y, baseX: current.x, baseY: current.y };
    }
  };

  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  useEffect(() => {
    const stage = stageRef.current;
    if (stage === null) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const img = imgRef.current;
      if (img === null) return;
      setView((current) => {
        const zoom = clampZoom(current.zoom * Math.exp(-event.deltaY * 0.0015));
        if (zoom <= 1) return { zoom: 1, x: 0, y: 0 };
        const rect = stage.getBoundingClientRect();
        const px = event.clientX - (rect.left + rect.width / 2);
        const py = event.clientY - (rect.top + rect.height / 2);
        const ratio = zoom / current.zoom;
        return clampView({ zoom, x: px - (px - current.x) * ratio, y: py - (py - current.y) * ratio }, stage, img);
      });
    };
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => stage.removeEventListener("wheel", onWheel);
  }, []);

  useEffect(() => {
    const stage = stageRef.current;
    if (stage === null) return;
    // Touch gestures use touch events instead of pointer events: iOS Safari
    // cancels pointer events when it claims a drag or pinch for scrolling,
    // which left a zoomed image stuck showing only part of itself.
    const onTouchStart = (event: TouchEvent) => {
      for (const touch of event.changedTouches) start(`t${touch.identifier}`, touch.clientX, touch.clientY);
    };
    const onTouchMove = (event: TouchEvent) => {
      event.preventDefault();
      for (const touch of event.changedTouches) move(`t${touch.identifier}`, touch.clientX, touch.clientY);
    };
    const onTouchEnd = (event: TouchEvent) => {
      for (const touch of event.changedTouches) end(`t${touch.identifier}`);
    };
    const prevent = (event: Event) => event.preventDefault();
    stage.addEventListener("touchstart", onTouchStart);
    stage.addEventListener("touchmove", onTouchMove, { passive: false });
    stage.addEventListener("touchend", onTouchEnd);
    stage.addEventListener("touchcancel", onTouchEnd);
    for (const name of ["gesturestart", "gesturechange", "gestureend"]) stage.addEventListener(name, prevent);
    return () => {
      stage.removeEventListener("touchstart", onTouchStart);
      stage.removeEventListener("touchmove", onTouchMove);
      stage.removeEventListener("touchend", onTouchEnd);
      stage.removeEventListener("touchcancel", onTouchEnd);
      for (const name of ["gesturestart", "gesturechange", "gestureend"]) stage.removeEventListener(name, prevent);
    };
  }, []);

  const zoomAround = (target: number, clientX: number, clientY: number): void => {
    const stage = stageRef.current;
    const img = imgRef.current;
    if (stage === null || img === null) return;
    setView((current) => {
      const zoom = clampZoom(target);
      if (zoom <= 1) return { zoom: 1, x: 0, y: 0 };
      const rect = stage.getBoundingClientRect();
      const px = clientX - (rect.left + rect.width / 2);
      const py = clientY - (rect.top + rect.height / 2);
      const ratio = zoom / current.zoom;
      return clampView({ zoom, x: px - (px - current.x) * ratio, y: py - (py - current.y) * ratio }, stage, img);
    });
  };

  const zoomBy = (factor: number): void => {
    const stage = stageRef.current;
    if (stage === null) return;
    const rect = stage.getBoundingClientRect();
    zoomAround(viewRef.current.zoom * factor, rect.left + rect.width / 2, rect.top + rect.height / 2);
  };

  const reset = (): void => setView({ zoom: 1, x: 0, y: 0 });

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.pointerType === "touch") return;
    const stage = stageRef.current;
    if (stage === null) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    try {
      stage.setPointerCapture(event.pointerId);
    } catch {
      // a synthetic or already-released pointer cannot be captured
    }
    start(`p${event.pointerId}`, event.clientX, event.clientY);
    if (viewRef.current.zoom > 1 || pointers.current.size >= 2) event.preventDefault();
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.pointerType === "touch") return;
    move(`p${event.pointerId}`, event.clientX, event.clientY);
  };

  const endPointer = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.pointerType === "touch") return;
    const stage = stageRef.current;
    end(`p${event.pointerId}`);
    if (stage !== null && stage.hasPointerCapture(event.pointerId)) stage.releasePointerCapture(event.pointerId);
  };

  const onStageClick = (event: ReactMouseEvent<HTMLDivElement>): void => {
    const stage = stageRef.current;
    const img = imgRef.current;
    if (stage === null || img === null || viewRef.current.zoom > 1) return;
    const rect = stage.getBoundingClientRect();
    const nw = img.naturalWidth;
    const nh = img.naturalHeight;
    if (nw === 0 || nh === 0) return;
    const fit = Math.min(rect.width / nw, rect.height / nh);
    const left = rect.left + (rect.width - nw * fit) / 2;
    const top = rect.top + (rect.height - nh * fit) / 2;
    const inside = event.clientX >= left && event.clientX <= left + nw * fit && event.clientY >= top && event.clientY <= top + nh * fit;
    if (!inside) lightbox.close();
  };

  const onDoubleClick = (event: ReactMouseEvent<HTMLDivElement>): void => {
    event.preventDefault();
    if (viewRef.current.zoom > 1) reset();
    else zoomAround(2, event.clientX, event.clientY);
  };

  const zoomed = view.zoom > 1;
  return (
    <>
      <DialogTitle className="image-lightbox-title">{image.name || t("image.title")}</DialogTitle>
      <button
        type="button"
        className="image-lightbox-close"
        aria-label={t("image.close")}
        title={t("image.close")}
        onClick={() => lightbox.close()}
      >
        <CloseIcon />
      </button>
      <div
        ref={stageRef}
        className={`image-lightbox-stage${zoomed ? " zoomed" : ""}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
        onClick={onStageClick}
        onDoubleClick={onDoubleClick}
      >
        <img
          ref={imgRef}
          src={image.src}
          alt={image.name}
          draggable={false}
          style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})` }}
        />
      </div>
      <div className="image-lightbox-tools">
        <button
          type="button"
          aria-label={t("image.zoomOut")}
          title={t("image.zoomOut")}
          disabled={view.zoom <= MIN_ZOOM}
          onClick={() => zoomBy(1 / 1.5)}
        >
          <MinusIcon />
        </button>
        <button
          type="button"
          className="image-lightbox-reset"
          aria-label={t("image.zoomReset")}
          title={t("image.zoomReset")}
          onClick={reset}
        >
          {Math.round(view.zoom * 100)}%
        </button>
        <button
          type="button"
          aria-label={t("image.zoomIn")}
          title={t("image.zoomIn")}
          disabled={view.zoom >= MAX_ZOOM}
          onClick={() => zoomBy(1.5)}
        >
          <PlusIcon />
        </button>
      </div>
    </>
  );
}

export function ImageLightbox() {
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      const button = target?.closest<HTMLElement>(".image-zoom");
      if (!button || lightbox.isOpen()) return;
      const img = button.querySelector<HTMLImageElement>("img");
      if (img === null) return;
      opener = button;
      void lightbox.open({ payload: { src: img.currentSrc || img.src, name: img.alt } });
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);

  return (
    <Dialog
      controller={lightbox}
      onOpenChange={(open) => {
        if (open || opener === null) return;
        const target = opener;
        opener = null;
        setTimeout(() => {
          if (target.isConnected && target.offsetParent !== null) target.focus();
        }, 0);
      }}
    >
      <DialogBackdrop className="image-lightbox-backdrop" />
      <DialogContent<LightboxImage> className="image-lightbox">
        {(state) => {
          const image = state.payload;
          return image === undefined ? null : <LightboxBody key={image.src} image={image} />;
        }}
      </DialogContent>
    </Dialog>
  );
}
