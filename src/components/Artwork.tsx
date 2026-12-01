import { useCallback, useRef, useState } from 'react';
import type { MediaItem } from '@shared/protocol';
import { Icon } from './Icon';

interface ArtworkProps {
  item: MediaItem | null;
  playing: boolean;
  onPalette?: (accent: string | null) => void;
}

/**
 * Now-playing artwork with a physical "lens" you can drag across it: the
 * magnifier follows the pointer and the image underneath shifts with a
 * parallax that matches the lens offset. Pointer events are captured so the
 * drag survives leaving the element, and the lens is disabled for touch
 * scrolling conflicts via `touch-action: none` in CSS.
 */
export function Artwork({ item, playing, onPalette }: ArtworkProps): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  const [lens, setLens] = useState<{ x: number; y: number; on: boolean }>({ x: 0, y: 0, on: false });
  const [failed, setFailed] = useState(false);

  const move = useCallback((clientX: number, clientY: number) => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    setLens({ x, y, on: true });
    // Parallax: shift the image opposite the lens so the surface feels thick.
    const nx = (x / rect.width - 0.5) * 2;
    const ny = (y / rect.height - 0.5) * 2;
    el.style.setProperty('--lens-x', `${(-nx * 12).toFixed(1)}px`);
    el.style.setProperty('--lens-y', `${(-ny * 12).toFixed(1)}px`);
    el.style.setProperty('--lens-zoom', '1.06');
  }, []);

  const reset = useCallback(() => {
    setLens((l) => ({ ...l, on: false }));
    const el = ref.current;
    if (el) {
      el.style.setProperty('--lens-x', '0px');
      el.style.setProperty('--lens-y', '0px');
      el.style.setProperty('--lens-zoom', '1');
    }
  }, []);

  const extractPalette = useCallback(
    (img: HTMLImageElement) => {
      if (!onPalette) return;
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 24;
        canvas.height = 24;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return;
        ctx.drawImage(img, 0, 0, 24, 24);
        const data = ctx.getImageData(0, 0, 24, 24).data;
        let r = 0;
        let g = 0;
        let b = 0;
        for (let i = 0; i < data.length; i += 4) {
          r += data[i] ?? 0;
          g += data[i + 1] ?? 0;
          b += data[i + 2] ?? 0;
        }
        const pixels = data.length / 4;
        r = Math.round(r / pixels);
        g = Math.round(g / pixels);
        b = Math.round(b / pixels);
        // Lift very dark artwork so the accent stays legible on a dark stage.
        const luma = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
        if (luma < 0.32) {
          const lift = (0.32 - luma) * 255;
          r = Math.min(255, Math.round(r + lift));
          g = Math.min(255, Math.round(g + lift));
          b = Math.min(255, Math.round(b + lift));
        }
        onPalette(`rgb(${r} ${g} ${b})`);
      } catch {
        onPalette(null);
      }
    },
    [onPalette],
  );

  const thumb = item?.thumbnail || (item ? `https://i.ytimg.com/vi/${item.videoId}/hqdefault.jpg` : '');

  return (
    <div
      ref={ref}
      className="artwork"
      data-lens={lens.on ? 'on' : 'off'}
      onPointerDown={(e) => {
        (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
        move(e.clientX, e.clientY);
      }}
      onPointerMove={(e) => {
        if (e.buttons === 1 || e.pointerType === 'mouse') move(e.clientX, e.clientY);
      }}
      onPointerUp={reset}
      onPointerLeave={(e) => {
        if (e.pointerType === 'mouse') reset();
      }}
      onPointerCancel={reset}
    >
      {item ? (
        <img
          src={failed && item.videoId ? `https://i.ytimg.com/vi/${item.videoId}/hqdefault.jpg` : thumb}
          alt=""
          crossOrigin="anonymous"
          draggable={false}
          decoding="async"
          onLoad={(e) => {
            setFailed(false);
            extractPalette(e.currentTarget);
          }}
          onError={() => setFailed(true)}
        />
      ) : (
        <div className="artwork__placeholder" aria-hidden="true">
          <div className="artwork__rings">
            <span />
            <span />
            <span />
          </div>
        </div>
      )}

      <div className="artwork__lens" style={{ left: lens.x, top: lens.y }} aria-hidden="true" />
      <div className="artwork__shade" aria-hidden="true" />

      <div className="artwork__state">
        <span className="artwork__badge">
          <Icon name={playing ? 'headphones' : 'pause'} size={13} />
          {playing ? 'Live' : 'Paused'}
        </span>
        {item ? (
          <span className="artwork__badge" title={item.title}>
            {item.artist}
          </span>
        ) : null}
      </div>
    </div>
  );
}

export function EmptyArtwork(): React.JSX.Element {
  return (
    <div className="artwork" aria-hidden="true">
      <div className="artwork__placeholder">
        <div className="artwork__rings">
          <span />
          <span />
          <span />
        </div>
      </div>
      <div className="artwork__shade" />
    </div>
  );
}
