'use client';

import { usePlayer as useVodPlayer } from '@videojs/react/video';
import { IconHeadphones, IconPlayerSkipForward, IconPlayerTrackNext, IconZzz } from '@tabler/icons-react';
import { useTranslations } from 'next-intl';
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, RefObject } from 'react';
import { useEffect, useRef, useState } from 'react';

import { Button as MediaButton } from '@/components/videojs/ui/button';
import { ButtonTooltip } from '@/components/videojs/ui/button-tooltip';
import type { BreakRange } from '@/app/hooks/useDetectedIntro';
import type { Chapter } from '@/app/hooks/useVideos';
import useSettingsStore from '@/app/store/useSettingsStore';
import { formatTime } from '@/app/util/playbackTime';
import classes from './PlayerExtras.module.css';

type MediaRef = RefObject<HTMLVideoElement | null>;

const selectWholeSecond = (state: unknown): number => {
  const currentTime = (state as { currentTime?: number }).currentTime;
  return typeof currentTime === 'number' && Number.isFinite(currentTime) ? Math.floor(currentTime) : 0;
};

const stopPlayerEvents = {
  onPointerDown: (e: ReactPointerEvent) => e.stopPropagation(),
  onPointerUp: (e: ReactPointerEvent) => e.stopPropagation(),
  onClick: (e: ReactMouseEvent) => e.stopPropagation(),
  onDoubleClick: (e: ReactMouseEvent) => e.stopPropagation(),
};

const seekBy = (el: HTMLVideoElement, seconds: number) => {
  const max = Number.isFinite(el.duration) ? el.duration : Number.POSITIVE_INFINITY;
  el.currentTime = Math.min(max, Math.max(0, el.currentTime + seconds));
};

// ---------------------------------------------------------------------------
// Lock screen / Control Center (Media Session API)

const LOCK_SCREEN_SEEK_SECONDS = 30;

export interface MediaSessionInfo {
  title: string;
  artist?: string;
  artwork?: string;
}

const artworkType = (url: string) => {
  const ext = url.split('?')[0].split('.').pop()?.toLowerCase();
  if (ext === 'png') return 'image/png';
  if (ext === 'webp') return 'image/webp';
  return 'image/jpeg';
};

// Handlers read the ref when called, so they keep working when the media
// element is replaced (e.g. switching to audio-only).
export function useMediaSession(playerRef: MediaRef, { title, artist, artwork }: MediaSessionInfo) {
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const session = navigator.mediaSession;

    try {
      const artworkUrl = artwork ? new URL(artwork, window.location.href).href : undefined;
      session.metadata = new MediaMetadata({
        title,
        artist: artist ?? '',
        album: 'Ganymede',
        artwork: artworkUrl ? [{ src: artworkUrl, sizes: '1280x720', type: artworkType(artworkUrl) }] : [],
      });
    } catch {
      // MediaMetadata is missing on some older browsers.
    }

    const withEl = (fn: (el: HTMLVideoElement, details: MediaSessionActionDetails) => void) =>
      (details: MediaSessionActionDetails) => {
        const el = playerRef.current;
        if (el) fn(el, details);
      };

    const handlers: [MediaSessionAction, MediaSessionActionHandler][] = [
      ['play', withEl((el) => { void el.play().catch(() => undefined); })],
      ['pause', withEl((el) => el.pause())],
      ['stop', withEl((el) => el.pause())],
      ['seekbackward', withEl((el, d) => seekBy(el, -(d.seekOffset ?? LOCK_SCREEN_SEEK_SECONDS)))],
      ['seekforward', withEl((el, d) => seekBy(el, d.seekOffset ?? LOCK_SCREEN_SEEK_SECONDS))],
      ['seekto', withEl((el, d) => {
        if (typeof d.seekTime !== 'number') return;
        if (d.fastSeek && 'fastSeek' in el) el.fastSeek(d.seekTime);
        else el.currentTime = d.seekTime;
      })],
    ];
    for (const [action, handler] of handlers) {
      try {
        session.setActionHandler(action, handler);
      } catch {
        // Unsupported action on this browser.
      }
    }

    // Keep the lock-screen scrubber in sync.
    const positionTimer = setInterval(() => {
      const el = playerRef.current;
      if (!el) return;
      session.playbackState = el.paused ? 'paused' : 'playing';
      if (!Number.isFinite(el.duration) || el.duration <= 0 || !('setPositionState' in session)) return;
      try {
        session.setPositionState({
          duration: el.duration,
          playbackRate: el.playbackRate || 1,
          position: Math.min(Math.max(0, el.currentTime), el.duration),
        });
      } catch {
        // Invalid state during source changes; next tick fixes it.
      }
    }, 1000);

    return () => {
      clearInterval(positionTimer);
      for (const [action] of handlers) {
        try {
          session.setActionHandler(action, null);
        } catch {
          // ignore
        }
      }
      session.metadata = null;
    };
  }, [playerRef, title, artist, artwork]);
}

// ---------------------------------------------------------------------------
// Press and hold for 2x

const HOLD_DELAY_MS = 400;
const HOLD_MOVE_TOLERANCE_PX = 12;
const HOLD_IGNORE_SELECTOR = [
  'button', 'a', 'input', 'select', 'textarea', 'form',
  '[role="slider"]', '[role="menu"]', '[role="dialog"]', '[role="menuitem"]',
  '.media-slider', '.video-controls-content',
].join(',');

export function HoldToSpeed({ playerRef, rate = 2 }: { playerRef: MediaRef; rate?: number }) {
  const t = useTranslations('VideoComponents');
  const anchorRef = useRef<HTMLSpanElement>(null);
  const [active, setActive] = useState(false);

  useEffect(() => {
    const surface = anchorRef.current?.closest<HTMLElement>('.video-skin');
    if (!surface) return;
    // Stop iOS from showing the copy/look-up callout on a long press.
    surface.style.setProperty('-webkit-touch-callout', 'none');
    surface.style.setProperty('-webkit-user-select', 'none');
    surface.style.setProperty('user-select', 'none');

    let timer: ReturnType<typeof setTimeout> | null = null;
    let pointerId: number | null = null;
    let startX = 0;
    let startY = 0;
    let holding = false;
    let previousRate = 1;

    const clearTimer = () => {
      if (timer) clearTimeout(timer);
      timer = null;
    };

    const release = () => {
      clearTimer();
      pointerId = null;
      if (!holding) return;
      holding = false;
      const el = playerRef.current;
      if (el) el.playbackRate = previousRate;
      setActive(false);
    };

    const onDown = (e: PointerEvent) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (!e.isPrimary || pointerId !== null) return;
      const target = e.target instanceof Element ? e.target : null;
      if (target?.closest(HOLD_IGNORE_SELECTOR)) return;
      const el = playerRef.current;
      if (!el || el.paused) return;
      pointerId = e.pointerId;
      startX = e.clientX;
      startY = e.clientY;
      timer = setTimeout(() => {
        timer = null;
        const media = playerRef.current;
        if (!media || media.paused) return;
        previousRate = media.playbackRate || 1;
        if (previousRate >= rate) return;
        media.playbackRate = rate;
        holding = true;
        setActive(true);
      }, HOLD_DELAY_MS);
    };

    const onMove = (e: PointerEvent) => {
      if (e.pointerId !== pointerId || holding || !timer) return;
      if (Math.hypot(e.clientX - startX, e.clientY - startY) > HOLD_MOVE_TOLERANCE_PX) {
        clearTimer();
        pointerId = null;
      }
    };

    const onEnd = (e: PointerEvent) => {
      if (e.pointerId === pointerId) release();
    };

    const onContextMenu = (e: Event) => {
      if (holding || timer) e.preventDefault();
    };

    surface.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
    surface.addEventListener('contextmenu', onContextMenu);
    window.addEventListener('blur', release);
    return () => {
      release();
      surface.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
      surface.removeEventListener('contextmenu', onContextMenu);
      window.removeEventListener('blur', release);
    };
  }, [playerRef, rate]);

  return (
    <>
      <span ref={anchorRef} hidden />
      {active && (
        <div className={classes.holdBadge} role="status" aria-label={t('holdSpeedActive', { rate })}>
          {rate}×
          <IconPlayerTrackNext size={16} />
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Touch controls auto-hide

const IDLE_HIDE_MS = 3000;
const IDLE_CHECK_MS = 500;
const CONTROL_SURFACES = '.video-controls-content';

/**
 * On iPhone the player's own idle timer can get pinned (a seek/volume slider
 * that never sees its pointer released, a control that keeps focus), so the
 * controls never fade. After a few idle seconds of playback this releases
 * what's pinning them, asks the player to hide, and if they still won't go,
 * hides them itself until the next touch. `panelOpen` also marks the player
 * so the top toolbar steps aside for the go-to-time and sleep panels.
 */
export function TouchControlsAutoHide({
  playerRef,
  panelOpen,
  hideControls,
}: {
  playerRef: MediaRef;
  panelOpen: boolean;
  hideControls?: () => void;
}) {
  const anchorRef = useRef<HTMLSpanElement>(null);
  const panelOpenRef = useRef(panelOpen);
  const hideRef = useRef(hideControls);

  useEffect(() => {
    hideRef.current = hideControls;
  }, [hideControls]);

  useEffect(() => {
    panelOpenRef.current = panelOpen;
    const surface = anchorRef.current?.closest<HTMLElement>('.video-skin');
    if (!surface) return;
    if (panelOpen) surface.setAttribute('data-panel-open', '');
    else surface.removeAttribute('data-panel-open');
  }, [panelOpen]);

  useEffect(() => {
    const surface = anchorRef.current?.closest<HTMLElement>('.video-skin');
    if (!surface || !window.matchMedia?.('(pointer: coarse)').matches) return;

    let lastInteraction = Date.now();
    let touching = 0;
    let nudged = false;

    const wake = () => {
      lastInteraction = Date.now();
      nudged = false;
      surface.removeAttribute('data-controls-idle');
    };
    const onDown = () => {
      touching++;
      wake();
    };
    const onUp = () => {
      touching = Math.max(0, touching - 1);
      lastInteraction = Date.now();
    };

    const releasePins = () => {
      // A slider ends its press (and its hold on the controls) on lostpointercapture.
      surface.querySelectorAll<HTMLElement>('.media-slider').forEach((slider) => {
        slider.dispatchEvent(new PointerEvent('lostpointercapture', { bubbles: true, pointerType: 'touch' }));
      });
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && surface.contains(focused) && !focused.matches('input, textarea')) {
        focused.blur();
      }
    };

    const check = () => {
      const media = playerRef.current;
      const visible = !!surface.querySelector(`${CONTROL_SURFACES}[data-visible]`);
      if (!visible) {
        surface.removeAttribute('data-controls-idle');
        nudged = false;
        return;
      }
      if (!media || media.paused || media.ended) return;
      // Missed pointerups shouldn't block hiding forever.
      if (touching > 0 && Date.now() - lastInteraction < 10000) return;
      if (panelOpenRef.current) return;
      if (surface.querySelector('[aria-expanded="true"]')) return;
      if (Date.now() - lastInteraction < IDLE_HIDE_MS) return;
      if (!nudged) {
        nudged = true;
        releasePins();
        hideRef.current?.();
        return;
      }
      surface.setAttribute('data-controls-idle', '');
    };

    surface.addEventListener('pointerdown', onDown, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onUp, true);
    surface.addEventListener('keydown', wake, true);
    const timer = setInterval(check, IDLE_CHECK_MS);
    return () => {
      clearInterval(timer);
      surface.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onUp, true);
      surface.removeEventListener('keydown', wake, true);
      surface.removeAttribute('data-controls-idle');
    };
  }, [playerRef]);

  return <span ref={anchorRef} hidden />;
}

// ---------------------------------------------------------------------------
// Sleep timer

export type SleepTimer =
  | { kind: 'minutes'; minutes: number; endsAt: number }
  | { kind: 'chapter'; endTime: number }
  | null;

const SLEEP_FADE_SECONDS = 8;
const SLEEP_TIMER_MINUTES = [15, 30, 45, 60, 90];

export const isSleepFading = (el: HTMLVideoElement | null) => el?.dataset.sleepFading === '1';

export const currentChapter = (chapters: Chapter[] | undefined, time: number) =>
  chapters?.find((c) => time >= c.start && time < c.end) ?? null;

// Pauses playback when the timer runs out, fading the volume over the last
// few seconds where the browser allows it (iOS ignores volume changes).
export function useSleepTimer(playerRef: MediaRef, timer: SleepTimer, setTimer: (timer: SleepTimer) => void) {
  useEffect(() => {
    if (!timer) return;
    let baseVolume: number | null = null;
    let fadingEl: HTMLVideoElement | null = null;

    const stopFade = () => {
      if (!fadingEl || baseVolume === null) return;
      fadingEl.volume = baseVolume;
      delete fadingEl.dataset.sleepFading;
      baseVolume = null;
      fadingEl = null;
    };

    const tick = () => {
      const el = playerRef.current;
      if (!el) return;
      const remaining = timer.kind === 'minutes'
        ? (timer.endsAt - Date.now()) / 1000
        : (timer.endTime - el.currentTime) / (el.playbackRate || 1);

      if (remaining <= 0.25) {
        el.pause();
        stopFade();
        setTimer(null);
        return;
      }
      if (remaining <= SLEEP_FADE_SECONDS && !el.paused) {
        if (baseVolume === null || fadingEl !== el) {
          stopFade();
          baseVolume = el.volume;
          fadingEl = el;
          el.dataset.sleepFading = '1';
        }
        el.volume = Math.max(0, Math.min(1, baseVolume * (remaining / SLEEP_FADE_SECONDS)));
      } else {
        stopFade();
      }
    };

    tick();
    const interval = setInterval(tick, 250);
    return () => {
      clearInterval(interval);
      stopFade();
    };
  }, [playerRef, timer, setTimer]);
}

const minutesLeft = (endsAt: number, now: number) => Math.max(1, Math.ceil((endsAt - now) / 60000));

// Wall-clock time that re-renders the caller every intervalMs while enabled.
function useNow(intervalMs: number, enabled: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    const update = () => setNow(Date.now());
    update();
    const interval = setInterval(update, intervalMs);
    return () => clearInterval(interval);
  }, [intervalMs, enabled]);
  return now;
}

export function SleepTimerButton({ timer, onClick }: { timer: SleepTimer; onClick: () => void }) {
  const t = useTranslations('VideoComponents');
  const now = useNow(15000, !!timer);
  const label = timer ? t('sleepTimerActive') : t('sleepTimer');
  const badge = !timer ? null : timer.kind === 'chapter' ? '⏹' : `${minutesLeft(timer.endsAt, now)}`;
  return (
    <ButtonTooltip label={label} side="top">
      <MediaButton type="button" onClick={onClick} aria-label={label} aria-pressed={!!timer} className={classes.badgeButton}>
        <IconZzz className="media-button-icon" />
        {badge && <span className={classes.buttonBadge}>{badge}</span>}
      </MediaButton>
    </ButtonTooltip>
  );
}

export function SleepTimerPanel({ playerRef, chapters, timer, setTimer, onClose }: {
  playerRef: MediaRef;
  chapters: Chapter[] | undefined;
  timer: SleepTimer;
  setTimer: (timer: SleepTimer) => void;
  onClose: () => void;
}) {
  const t = useTranslations('VideoComponents');
  const currentSecond = useVodPlayer(selectWholeSecond);
  const chapter = currentChapter(chapters, currentSecond);
  const now = useNow(5000, timer?.kind === 'minutes');

  const choose = (next: SleepTimer) => {
    setTimer(next);
    onClose();
  };

  let status: string | null = null;
  if (timer?.kind === 'minutes') {
    status = t('sleepTimerStopsIn', { minutes: minutesLeft(timer.endsAt, now) });
  } else if (timer?.kind === 'chapter') {
    status = t('sleepTimerStopsAt', { time: formatTime(timer.endTime) });
  }

  return (
    <div className={classes.panel} role="dialog" aria-label={t('sleepTimer')} {...stopPlayerEvents}>
      <div className={classes.panelHeader}>
        <span>{t('sleepTimer')}</span>
        <button type="button" className={classes.panelClose} onClick={onClose} aria-label={t('goToTimeCancel')}>✕</button>
      </div>
      {status && <div className={classes.panelStatus}>{status}</div>}
      <div className={classes.panelOptions}>
        {SLEEP_TIMER_MINUTES.map((minutes) => (
          <button
            key={minutes}
            type="button"
            className={classes.panelOption}
            data-active={(timer?.kind === 'minutes' && timer.minutes === minutes) || undefined}
            onClick={() => choose({ kind: 'minutes', minutes, endsAt: Date.now() + minutes * 60000 })}
          >
            {t('sleepTimerMinutes', { minutes })}
          </button>
        ))}
        <button
          type="button"
          className={classes.panelOption}
          disabled={!chapter}
          data-active={timer?.kind === 'chapter' || undefined}
          onClick={() => {
            const el = playerRef.current;
            const now = el ? el.currentTime : currentSecond;
            const current = currentChapter(chapters, now);
            if (current) choose({ kind: 'chapter', endTime: current.end });
          }}
        >
          {t('sleepTimerEndOfChapter')}
        </button>
        {timer && (
          <button type="button" className={classes.panelOption} data-variant="off" onClick={() => choose(null)}>
            {t('sleepTimerOff')}
          </button>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Skip break

const BREAK_BUTTON_MIN_REMAINING = 10;
const AUTO_SKIP_WINDOW_SECONDS = 3;
const SKIPPED_NOTICE_MS = 6000;

export function SkipBreakButton({ playerRef, breaks }: { playerRef: MediaRef; breaks: BreakRange[] }) {
  const t = useTranslations('VideoComponents');
  const autoSkip = useSettingsStore((state) => state.autoSkipBreaks);
  const currentSecond = useVodPlayer(selectWholeSecond);
  const autoSkipped = useRef(new Set<number>());
  const [notice, setNotice] = useState<BreakRange | null>(null);

  const current = breaks.find((b) => currentSecond >= b.start && currentSecond < b.end - 5) ?? null;

  // Auto-skip only when playback runs into the start of a break, so seeking
  // into the middle of one on purpose isn't undone.
  useEffect(() => {
    if (!autoSkip || !current) return;
    const el = playerRef.current;
    if (!el || el.paused) return;
    if (currentSecond - current.start > AUTO_SKIP_WINDOW_SECONDS) return;
    if (autoSkipped.current.has(current.start)) return;
    autoSkipped.current.add(current.start);
    el.currentTime = current.end;
    setNotice(current);
  }, [autoSkip, current, currentSecond, playerRef]);

  useEffect(() => {
    if (!notice) return;
    const timeout = setTimeout(() => setNotice(null), SKIPPED_NOTICE_MS);
    return () => clearTimeout(timeout);
  }, [notice]);

  if (notice) {
    const minutes = Math.max(1, Math.round((notice.end - notice.start) / 60));
    return (
      <div className={classes.skipNotice} role="status" {...stopPlayerEvents}>
        <span>{t('breakSkipped', { minutes })}</span>
        <button
          type="button"
          className={classes.skipNoticeUndo}
          onClick={(e) => {
            e.stopPropagation();
            const el = playerRef.current;
            if (el) el.currentTime = notice.start + AUTO_SKIP_WINDOW_SECONDS + 1;
            setNotice(null);
          }}
        >
          {t('breakSkippedUndo')}
        </button>
      </div>
    );
  }

  if (!current || current.end - currentSecond <= BREAK_BUTTON_MIN_REMAINING) return null;

  return (
    <button
      type="button"
      className={classes.skipButton}
      {...stopPlayerEvents}
      onClick={(e) => {
        e.stopPropagation();
        const el = playerRef.current;
        if (!el) return;
        el.currentTime = current.end;
        if (el.paused) void el.play().catch(() => undefined);
      }}
    >
      {t('skipBreak')}
      <IconPlayerSkipForward size={16} />
    </button>
  );
}

// ---------------------------------------------------------------------------
// Audio-only mode

export function AudioOnlyButton({ active, available, onToggle }: { active: boolean; available: boolean; onToggle: () => void }) {
  const t = useTranslations('VideoComponents');
  const label = !available ? t('audioOnlyUnavailable') : active ? t('audioOnlyOff') : t('audioOnlyOn');
  return (
    <ButtonTooltip label={label} side="top">
      <MediaButton
        type="button"
        onClick={onToggle}
        aria-label={label}
        aria-pressed={active}
        disabled={!available}
        className={classes.toggleButton}
        data-active={active || undefined}
      >
        <IconHeadphones className="media-button-icon" />
      </MediaButton>
    </ButtonTooltip>
  );
}

export function AudioOnlyOverlay({ poster }: { poster: string }) {
  const t = useTranslations('VideoComponents');
  return (
    <div className={classes.audioOverlay} aria-hidden="true">
      {/* eslint-disable-next-line @next/next/no-img-element -- media-server image, sized by CSS */}
      {poster && <img className={classes.audioOverlayImage} src={poster} alt="" />}
      <div className={classes.audioOverlayLabel}>
        <IconHeadphones size={18} />
        {t('audioOnlyPlaying')}
      </div>
    </div>
  );
}
