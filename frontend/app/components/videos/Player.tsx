import { ArchiveStatus, isArchiveActive } from "@/app/util/archiveStatus";
import { Video, VideoPlayer as VideoJsPlayer, usePlayer as useVodPlayer } from '@videojs/react/video';
import { GanymedeLivePlayer as LiveVideoJsPlayer, useGanymedeLivePlayer as useLivePlayer } from './livePlayer';
import { HlsJsVideo } from '@videojs/react/media/hlsjs-video';
import { I18nProvider } from '@videojs/react/i18n';
import { VideoSkin } from '@/components/videojs/video/skin';
import { LiveVideoSkin } from '@/components/videojs/live-video/skin';
import { Video as VideoType, VideoType as GanymedeVideoType } from '@/app/hooks/useVideos';
import classes from "./Player.module.css"
import type { CSSProperties, ReactNode } from 'react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useMounted } from '@/app/hooks/useMounted';
import { env } from 'next-runtime-env';
import dayjs from 'dayjs';
import { useLocale, useTranslations } from 'next-intl';
import { ActionIcon, FloatingWindow } from '@mantine/core';
import { IconClockSearch, IconPin, IconPinnedOff, IconPlayerSkipForward } from '@tabler/icons-react';
import { formatTime, loadLocalProgress, parseTimeInput, saveLocalProgress } from '@/app/util/playbackTime';
import { Button as MediaButton } from '@/components/videojs/ui/button';
import { ButtonTooltip } from '@/components/videojs/ui/button-tooltip';
import type { FormEvent, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, RefObject } from 'react';
import { mediaSrc } from '@/app/util/util';
import { useAudioOnlyAvailable, useDetectedBreaks, useDetectedIntroStart } from '@/app/hooks/useDetectedIntro';
import { AudioOnlyButton, AudioOnlyOverlay, HoldToSpeed, isSleepFading, TouchControlsAutoHide, SkipBreakButton, SleepTimerButton, SleepTimerPanel, useMediaSession, useSleepTimer } from './PlayerExtras';
import type { SleepTimer } from './PlayerExtras';
import { extractVideoNoteTimestamps } from '@/app/util/videoNotes';
import { PlaybackStatus, useFetchPlaybackForVideo, useSetPlaybackProgressForVideo, useStartPlaybackForVideo, useUpdatePlaybackProgressForVideo } from '@/app/hooks/usePlayback';
import { useAxiosPrivate } from '@/app/hooks/useAxios';
import useAuthStore from '@/app/store/useAuthStore';
import { useSearchParams } from 'next/navigation';
import VideoEventBus from '@/app/util/VideoEventBus';
import VideoPlayerTheaterModeIcon from './PlayerTheaterModeIcon';
import useSettingsStore from '@/app/store/useSettingsStore';
import VideoPlayerHideChatIcon from './PlayerHideChatIcon';
import VideoPlayerAbsoluteTimeIcon from './PlayerAbsoluteTimeIcon';
import type { GanymedePlayerRef } from './ganymedePlayerRef';

interface Params {
  video: VideoType;
  ref: GanymedePlayerRef;
}

const AbsoluteTimePopup = ({ startedAt, currentTime }: { startedAt: string | Date; currentTime: number }) => {
  const t = useTranslations('VideoComponents');
  const pinnedPosition = useSettingsStore((state) => state.absoluteTimePinnedPosition);
  const setPinnedPosition = useSettingsStore((state) => state.setAbsoluteTimePinnedPosition);
  const pinned = pinnedPosition !== null;
  // Keep the initial position stable so pinning/unpinning does not move the popup.
  const [initialPosition] = useState(() => pinnedPosition ?? { top: 80, left: 16 });
  const popupRef = useRef<HTMLDivElement>(null);

  const togglePinned = () => {
    if (pinned) {
      setPinnedPosition(null);
    } else if (popupRef.current) {
      const { top, left } = popupRef.current.getBoundingClientRect();
      setPinnedPosition({ top, left });
    }
  };
  const [portalTarget, setPortalTarget] = useState<HTMLElement | undefined>(undefined);

  useEffect(() => {
    const updatePortalTarget = () => {
      setPortalTarget(document.fullscreenElement as HTMLElement | null ?? undefined);
    };
    updatePortalTarget();
    document.addEventListener('fullscreenchange', updatePortalTarget);
    return () => document.removeEventListener('fullscreenchange', updatePortalTarget);
  }, []);

  const flooredCurrentTime = Math.floor(currentTime);
  const absoluteTime = useMemo(
    () => dayjs(startedAt).add(flooredCurrentTime, 'second'),
    [startedAt, flooredCurrentTime],
  );

  return (
    <FloatingWindow
      ref={popupRef}
      radius="sm"
      py={4}
      px={8}
      bg={pinned ? 'transparent' : 'rgba(0, 0, 0, 0.7)'}
      c="white"
      enabled={!pinned}
      excludeDragHandleSelector="button"
      initialPosition={initialPosition}
      constrainToViewport
      className={classes.absoluteTimePopup}
      data-pinned={pinned || undefined}
      portalProps={{ target: portalTarget }}
      role="dialog"
      aria-label={t('absoluteTime')}
    >
      <span className={classes.absoluteTimeText}>{absoluteTime.format('YYYY-MM-DD HH:mm:ss')}</span>
      <ActionIcon
        className={classes.absoluteTimePin}
        variant="subtle"
        color="gray"
        size="sm"
        aria-label={t(pinned ? 'unpinAbsoluteTime' : 'pinAbsoluteTime')}
        title={t(pinned ? 'unpinAbsoluteTime' : 'pinAbsoluteTime')}
        aria-pressed={pinned}
        onClick={togglePinned}
      >
        {pinned ? <IconPinnedOff size={16} /> : <IconPin size={16} />}
      </ActionIcon>
    </FloatingWindow>
  );
};

// Preset `usePlayer` hooks are typed, but TS resolves the selector state as
// `unknown` under the repo toolchain; narrow at the selection site.
// Absolute time only needs whole seconds, so render once per second.
const selectWholeSecond = (state: unknown): number => {
  const currentTime = (state as { currentTime?: number }).currentTime;
  return typeof currentTime === 'number' && Number.isFinite(currentTime) ? Math.floor(currentTime) : 0;
};

const AbsoluteTimeDisplay = ({ startedAt }: { startedAt: string | Date }) => {
  const currentSecond = useVodPlayer(selectWholeSecond);
  return <AbsoluteTimePopup startedAt={startedAt} currentTime={currentSecond} />;
};

const LiveAbsoluteTimeDisplay = ({ startedAt }: { startedAt: string | Date }) => {
  const currentSecond = useLivePlayer(selectWholeSecond);
  return <AbsoluteTimePopup startedAt={startedAt} currentTime={currentSecond} />;
};

// Return to 1x at the live edge so playback does not fall behind.
const LiveCatchUpSpeedReset = () => {
  const caughtUpWhileFast = useLivePlayer((s) => {
    const { currentTime, liveEdgeStart, playbackRate, seekable } = s as unknown as {
      currentTime: number;
      liveEdgeStart: number;
      playbackRate: number;
      seekable?: ReadonlyArray<readonly [number, number]>;
    };
    if (!Number.isFinite(playbackRate) || playbackRate <= 0 || playbackRate === 1) return false;
    if (Number.isFinite(liveEdgeStart)) return currentTime >= liveEdgeStart;
    // Fall back to the last 10 seconds.
    const lastRange = seekable && seekable.length > 0 ? seekable[seekable.length - 1] : undefined;
    const recordingEnd = lastRange ? lastRange[1] : Number.NaN;
    return Number.isFinite(recordingEnd) && currentTime >= recordingEnd - 10;
  });
  const setPlaybackRate = useLivePlayer(
    (s) => (s as unknown as { setPlaybackRate: (rate: number) => void }).setPlaybackRate,
  );

  useEffect(() => {
    if (caughtUpWhileFast) setPlaybackRate(1);
  }, [caughtUpWhileFast, setPlaybackRate]);

  return null;
};

const GoToTimeButton = ({ onClick }: { onClick: () => void }) => {
  const t = useTranslations('VideoComponents');
  return (
    <ButtonTooltip label={t('goToTime')} side="top">
      <MediaButton type="button" onClick={onClick} aria-label={t('goToTime')}>
        <IconClockSearch className="media-button-icon" />
      </MediaButton>
    </ButtonTooltip>
  );
};

// Stop taps/keys inside overlays from reaching player gestures and hotkeys.
const stopPlayerEvents = {
  onPointerDown: (e: ReactPointerEvent) => e.stopPropagation(),
  onPointerUp: (e: ReactPointerEvent) => e.stopPropagation(),
  onClick: (e: ReactMouseEvent) => e.stopPropagation(),
  onDoubleClick: (e: ReactMouseEvent) => e.stopPropagation(),
  onKeyDown: (e: ReactKeyboardEvent) => e.stopPropagation(),
};

const GoToTimePanel = ({ playerRef, onClose }: { playerRef: RefObject<HTMLVideoElement | null>; onClose: () => void }) => {
  const t = useTranslations('VideoComponents');
  const currentSecond = useVodPlayer(selectWholeSecond);
  const [value, setValue] = useState(() => formatTime(currentSecond));
  const [invalid, setInvalid] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.select();
  }, []);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const el = playerRef.current;
    const seconds = parseTimeInput(value);
    if (!el || seconds === null) {
      setInvalid(true);
      return;
    }
    const max = Number.isFinite(el.duration) ? Math.max(0, el.duration - 1) : seconds;
    el.currentTime = Math.min(seconds, max);
    onClose();
  };

  return (
    <form className={classes.goToTimePanel} onSubmit={submit} {...stopPlayerEvents}>
      <label className={classes.goToTimeLabel} htmlFor="ganymede-go-to-time">{t('goToTime')}</label>
      <input
        id="ganymede-go-to-time"
        ref={inputRef}
        className={classes.goToTimeInput}
        data-invalid={invalid || undefined}
        value={value}
        onChange={(e) => { setValue(e.target.value); setInvalid(false); }}
        onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') onClose(); }}
        inputMode="text"
        autoComplete="off"
        placeholder={t('goToTimePlaceholder')}
        aria-invalid={invalid}
      />
      <button type="submit" className={classes.goToTimeGo}>{t('goToTimeGo')}</button>
      <button type="button" className={classes.goToTimeCancel} onClick={onClose} aria-label={t('goToTimeCancel')}>✕</button>
    </form>
  );
};

// Detected intros shorter than this aren't worth a button.
const MIN_INTRO_SECONDS = 15;

const SkipIntroButton = ({ playerRef, detectedStart }: { playerRef: RefObject<HTMLVideoElement | null>; detectedStart: number | null }) => {
  const t = useTranslations('VideoComponents');
  const fallbackSeconds = useSettingsStore((state) => state.skipIntroFallbackSeconds);
  const currentSecond = useVodPlayer(selectWholeSecond);
  const target = detectedStart ?? fallbackSeconds;
  if (!target || target < MIN_INTRO_SECONDS || currentSecond >= target - 2) return null;
  return (
    <button
      type="button"
      className={classes.skipIntro}
      {...stopPlayerEvents}
      onClick={(e) => {
        e.stopPropagation();
        const el = playerRef.current;
        if (!el) return;
        el.currentTime = target;
        if (el.paused) void el.play().catch(() => undefined);
      }}
    >
      {t('skipIntro')}
      <IconPlayerSkipForward size={16} />
    </button>
  );
};

type ControlsToggle = (forceShow?: boolean) => boolean;
const selectToggleControls = (state: unknown): ControlsToggle | undefined =>
  (state as { toggleControls?: ControlsToggle }).toggleControls;

const VodControlsAutoHide = ({ playerRef, panelOpen }: { playerRef: RefObject<HTMLVideoElement | null>; panelOpen: boolean }) => {
  const toggleControls = useVodPlayer(selectToggleControls);
  const hide = useCallback(() => { toggleControls?.(false); }, [toggleControls]);
  return <TouchControlsAutoHide playerRef={playerRef} panelOpen={panelOpen} hideControls={hide} />;
};

const LiveControlsAutoHide = ({ playerRef }: { playerRef: RefObject<HTMLVideoElement | null> }) => {
  const toggleControls = useLivePlayer(selectToggleControls);
  const hide = useCallback(() => { toggleControls?.(false); }, [toggleControls]);
  return <TouchControlsAutoHide playerRef={playerRef} panelOpen={false} hideControls={hide} />;
};

const PlayerCustomControls = ({ showChatControl, onGoToTime, extra }: { showChatControl: boolean; onGoToTime?: () => void; extra?: ReactNode }) => {
  return (
    <>
      {onGoToTime && <GoToTimeButton onClick={onGoToTime} />}
      {extra}
      <VideoPlayerTheaterModeIcon />
      <VideoPlayerAbsoluteTimeIcon />
      {showChatControl && <VideoPlayerHideChatIcon />}
    </>
  );
};

const VideoPlayer = ({ video, ref }: Params) => {
  const searchParams = useSearchParams()
  const locale = useLocale();

  const isLoggedIn = useAuthStore(state => state.isLoggedIn);

  const player = ref;
  const hasStartedPlayback = useRef(false);
  const hasInitializedPlaybackTime = useRef(false);
  const pendingResumeTime = useRef<number | null>(null);
  const resumeResolved = useRef(false);
  const lastKnownTime = useRef(0);
  const lastKnownPlaying = useRef(false);
  const resumePlayAfterSwitch = useRef(false);
  const switchFrom = useRef<{ time: number; playing: boolean } | null>(null);
  const [goToTimeOpen, setGoToTimeOpen] = useState(false);
  const [sleepTimerOpen, setSleepTimerOpen] = useState(false);
  const [sleepTimer, setSleepTimer] = useState<SleepTimer>(null);
  const mounted = useMounted();

  const updatePlaybackProgressMutation = useUpdatePlaybackProgressForVideo()
  const setPlaybackProgressMutation = useSetPlaybackProgressForVideo()

  const videoTheaterMode = useSettingsStore((state) => state.videoTheaterMode);
  const showAbsoluteTime = useSettingsStore((state) => state.showAbsoluteTime);
  // video_start_at is the wall-clock time of video second 0 for live
  // archives, resolved to match the chat sync; falls back to created_at.
  const startedAt = video.type === GanymedeVideoType.Live
    ? (video.video_start_at || video.created_at)
    : video.streamed_at;
  const autoplayVideo = useSettingsStore((state) => state.autoplayVideo);

  const axiosPrivate = useAxiosPrivate();
  // get playback data
  const { data: playbackData, isFetched: playbackFetched } = useFetchPlaybackForVideo(axiosPrivate, video.id, {
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
    enabled: (isLoggedIn)
  })

  // start playback
  const startPlaybackMutation = useStartPlaybackForVideo(axiosPrivate, video.id)
  useEffect(() => {
    if (isLoggedIn && !hasStartedPlayback.current) {
      startPlaybackMutation.mutate();
      hasStartedPlayback.current = true;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const isHls = isArchiveActive(video.status) || video.video_path.endsWith("m3u8");

  // Written next to the video by the server's intro detector.
  const introStart = useDetectedIntroStart(
    video.status === ArchiveStatus.Completed && video.video_path
      ? mediaSrc(video.video_path.replace(/\.[^./]+$/, ".intro.json"))
      : null,
  );

  // Sidecars written next to the video by bin/intro-detector.py.
  const sidecarUrl = (suffix: string) =>
    video.status === ArchiveStatus.Completed && video.video_path
      ? mediaSrc(video.video_path.replace(/\.[^./]+$/, suffix))
      : null;
  const breaksUrl = sidecarUrl(".breaks.json");
  const audioCopyUrl = sidecarUrl(".audio.m4a");
  const breaks = useDetectedBreaks(breaksUrl);
  const audioOnlyAvailable = useAudioOnlyAvailable(audioCopyUrl);
  const audioOnlyPreferred = useSettingsStore((state) => state.audioOnly);
  const setAudioOnlyPreferred = useSettingsStore((state) => state.setAudioOnly);
  const audioOnly = audioOnlyPreferred && audioOnlyAvailable && !!audioCopyUrl;

  const videoSrc = useMemo(() => {
    // Allow for processing videos to be played via HLS from the temp directory if enabled
    if (isArchiveActive(video.status)) {
      return `${mediaSrc(video.tmp_video_hls_path)}/${video.ext_stream_id || video.ext_id}-video.m3u8`;
    }
    if (audioOnly && audioCopyUrl) return audioCopyUrl;
    return mediaSrc(video.video_path);
  }, [video.status, video.tmp_video_hls_path, video.ext_stream_id, video.ext_id, video.video_path, audioOnly, audioCopyUrl]);

  const videoPoster = useMemo(() => {
    if (video.thumbnail_path) {
      return mediaSrc(video.thumbnail_path);
    }
    return "";
  }, [video.thumbnail_path]);

  const chapterSrc = useMemo(() => {
    if (video.status !== ArchiveStatus.Completed) return undefined;
    return `${(env('NEXT_PUBLIC_API_URL') ?? '')}/api/v1/chapter/video/${video.id}/webvtt`;
  }, [video.status, video.id]);

  // thumbnails URL only when not processing
  const thumbnailsSrc = useMemo(() => {
    if (video.status !== ArchiveStatus.Completed) return undefined;
    return `${(env('NEXT_PUBLIC_API_URL') ?? '')}/api/v1/vod/${video.id}/thumbnails/vtt`;
  }, [video.status, video.id]);

  const noteBookmarks = useMemo(
    () => extractVideoNoteTimestamps(video.notes, video.id),
    [video.notes, video.id],
  );

  // Wait for the media element to have metadata before seeking; setting
  // currentTime earlier is dropped by hls.js/iOS and the resume is lost.
  const applyPendingResume = useCallback(() => {
    const el = player.current;
    if (!el) return;
    if (hasInitializedPlaybackTime.current) return;
    if (!resumeResolved.current) return;
    if (pendingResumeTime.current === null) {
      hasInitializedPlaybackTime.current = true;
      return;
    }
    if (el.readyState < HTMLMediaElement.HAVE_METADATA) return;
    let target = pendingResumeTime.current;
    // Finished videos start over instead of resuming at the credits.
    if (Number.isFinite(el.duration) && el.duration > 0 && target >= el.duration - 10) target = 0;
    try {
      el.currentTime = target;
    } catch {
      return;
    }
    lastKnownTime.current = target;
    hasInitializedPlaybackTime.current = true;
    if (resumePlayAfterSwitch.current) {
      resumePlayAfterSwitch.current = false;
      void el.play().catch(() => undefined);
    }
  }, [player]);

  // Switching between the video and the audio-only copy reloads the media
  // element; carry the position (and playing state) across through the same
  // resume path, which also blocks progress saves until the seek lands.
  const previousSrc = useRef(videoSrc);
  useLayoutEffect(() => {
    if (previousSrc.current === videoSrc) return;
    previousSrc.current = videoSrc;
    // Prefer the position recorded by the toggle itself; the element has
    // already been given the new source by the time this runs.
    const from = switchFrom.current ?? { time: lastKnownTime.current, playing: lastKnownPlaying.current };
    switchFrom.current = null;
    if (!hasInitializedPlaybackTime.current || !(from.time > 0)) return;
    pendingResumeTime.current = from.time;
    resumePlayAfterSwitch.current = from.playing;
    hasInitializedPlaybackTime.current = false;
  }, [videoSrc, player]);

  // Resolve the resume target: ?t= wins, otherwise the newer of this device's
  // saved position and the server's.
  useEffect(() => {
    if (resumeResolved.current) return;
    if (isLoggedIn && !playbackFetched) return;
    resumeResolved.current = true;

    const urlTime = parseTimeInput(searchParams.get("t"));
    if (urlTime !== null) {
      pendingResumeTime.current = urlTime;
    } else {
      const local = loadLocalProgress(video.id);
      const serverTime = playbackData?.time ?? null;
      const serverUpdatedAt = playbackData?.updated_at ? new Date(playbackData.updated_at).getTime() : 0;
      if (local && (serverTime == null || local.savedAt > serverUpdatedAt)) {
        pendingResumeTime.current = local.time;
      } else if (serverTime != null && serverTime > 0) {
        pendingResumeTime.current = serverTime;
      }
    }
    applyPendingResume();
  }, [isLoggedIn, playbackFetched, playbackData, searchParams, video.id, applyPendingResume]);

  const applyStoredVolume = useCallback(() => {
    const el = player.current;
    if (!el) return;
    try {
      const localVolume = localStorage.getItem("ganymede-volume");
      if (localVolume !== null) {
        const parsed = parseFloat(localVolume);
        if (Number.isFinite(parsed)) {
          el.volume = Math.min(1, Math.max(0, parsed));
        }
      }
    } catch {
      // localStorage may be unavailable; keep element default.
    }
  }, [player]);

  const handleVolumeChange = useCallback(() => {
    const el = player.current;
    if (!el || isSleepFading(el)) return;
    const volume = el.volume;
    if (volume !== 1) {
      try {
        localStorage.setItem("ganymede-volume", volume.toString());
      } catch {
        // Ignore storage errors.
      }
    }
  }, [player]);

  const handleMediaReady = useCallback(() => {
    applyStoredVolume();
    applyPendingResume();
  }, [applyStoredVolume, applyPendingResume]);

  // Retry resume once the element exists and the target is known.
  useEffect(() => {
    if (!mounted) return;
    applyPendingResume();
  }, [mounted, playbackData, videoSrc, applyPendingResume]);


  // Read the current video and mutation callbacks without restarting the timer on every render.
  const reportPlaybackProgress = useRef<((force?: boolean) => boolean) | null>(null);
  useEffect(() => {
    reportPlaybackProgress.current = (force = false) => {
      // Never report before resuming, or a fresh load at 0:00 overwrites saved progress.
      if (!hasInitializedPlaybackTime.current) return false;
      const el = player.current;
      if (!force && (!el || el.paused)) return false;
      const playerTimeInt = Math.floor(el ? el.currentTime : lastKnownTime.current);
      if (playerTimeInt === 0) return false;

      updatePlaybackProgressMutation.mutate({
        axiosPrivate,
        videoId: video.id,
        time: playerTimeInt,
      });

      if (video.status === ArchiveStatus.Completed && playerTimeInt / video.duration >= 0.98) {
        setPlaybackProgressMutation.mutate({
          axiosPrivate,
          videoId: video.id,
          status: PlaybackStatus.Finished,
        });
        return true;
      }
      return false;
    };
  }, [player, video, axiosPrivate, updatePlaybackProgressMutation, setPlaybackProgressMutation]);

  // Playback progress reporting
  useEffect(() => {
    if (!isLoggedIn) return;
    const playbackInterval = setInterval(() => {
      if (reportPlaybackProgress.current?.()) clearInterval(playbackInterval);
    }, 10000);
    return () => clearInterval(playbackInterval);
  }, [isLoggedIn, video.id, video.status]);

  // Save progress whenever playback stops or the page may be torn down
  // (rotation, app switch, tab eviction, navigation).
  const flushProgress = useCallback(() => {
    if (!hasInitializedPlaybackTime.current) return;
    const time = player.current ? player.current.currentTime : lastKnownTime.current;
    saveLocalProgress(video.id, time);
    if (isLoggedIn) reportPlaybackProgress.current?.(true);
  }, [player, video.id, isLoggedIn]);

  const flushProgressRef = useRef(flushProgress);
  useEffect(() => {
    flushProgressRef.current = flushProgress;
  }, [flushProgress]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flushProgressRef.current();
    };
    const onPageHide = () => flushProgressRef.current();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      flushProgressRef.current();
    };
  }, []);

  // Cheap local save every few seconds while playing.
  useEffect(() => {
    const localInterval = setInterval(() => {
      const el = player.current;
      if (!el || el.paused || !hasInitializedPlaybackTime.current) return;
      saveLocalProgress(video.id, el.currentTime);
    }, 3000);
    return () => clearInterval(localInterval);
  }, [player, video.id]);

  // Fast tick for chat player - set player information in bus
  useEffect(() => {
    const ticketInterval = setInterval(() => {
      if (player.current == null) return;
      if (hasInitializedPlaybackTime.current) {
        lastKnownTime.current = player.current.currentTime;
        lastKnownPlaying.current = !player.current.paused;
      }

      let time = player.current.currentTime
      // Clip chats are offset with the position of the clip in the VOD
      // Append the offset to the current player time to account for this
      if (video.type == GanymedeVideoType.Clip && video.clip_vod_offset) {
        time = time + video.clip_vod_offset
      };

      VideoEventBus.setData({
        isPaused: player.current.paused,
        isPlaying: !player.current.paused,
        time: time
      })
    }, 100);
    return () => {
      clearInterval(ticketInterval);
    };
  }, [player, video.clip_vod_offset, video.type]);

  // Pause on link clicks so player updates do not delay navigation.
  useEffect(() => {
    const pauseWhenLeavingPage = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!(anchor instanceof HTMLAnchorElement)) return;
      if ((anchor.target && anchor.target !== '_self') || anchor.hasAttribute('download')) return;
      const url = new URL(anchor.href, window.location.href);
      if (url.origin !== window.location.origin || url.pathname === window.location.pathname) return;
      player.current?.pause();
    };
    document.addEventListener('click', pauseWhenLeavingPage, true);
    return () => document.removeEventListener('click', pauseWhenLeavingPage, true);
  }, [player]);

  useMediaSession(player, {
    title: video.title,
    artist: video.edges?.channel?.display_name,
    artwork: videoPoster,
  });

  useSleepTimer(player, sleepTimer, setSleepTimer);

  const skinStyle = {
    '--media-accent-color': 'var(--mantine-color-violet-6)',
    '--media-object-fit': 'contain',
    '--media-border-radius': '0',
    '--media-video-border-radius': '0',
  } as CSSProperties;

  // Avoid SSR mismatch: Video.js media engines need the browser.
  if (!mounted) {
    return (
      <div
        className={
          videoTheaterMode
            ? classes.mediaPlayerTheaterMode
            : classes.mediaPlayer
        }
      />
    );
  }

  const mediaProps = {
    ref: player,
    src: videoSrc,
    crossOrigin: "anonymous" as const,
    playsInline: true,
    autoPlay: autoplayVideo,
    preload: "auto" as const,
    onLoadedMetadata: handleMediaReady,
    onCanPlay: handleMediaReady,
    onVolumeChange: handleVolumeChange,
    onDurationChange: applyPendingResume,
    onPause: flushProgress,
  };

  const closeGoToTime = () => setGoToTimeOpen(false);
  const closeSleepTimer = () => setSleepTimerOpen(false);
  const useHls = isHls && !audioOnly;

  return (
    <div className={classes.playerWrapper}>
      {isArchiveActive(video.status) ? (
        <LiveVideoJsPlayer title={video.title} poster={videoPoster}>
          <I18nProvider locale={locale}>
            <LiveVideoSkin
              className={
                `${videoTheaterMode
                  ? classes.mediaPlayerTheaterMode
                  : classes.mediaPlayer} ${classes.controlsHost}`
              }
              style={skinStyle}
              customControls={<PlayerCustomControls showChatControl={false} />}
            >
              <HlsJsVideo {...mediaProps} />
              <LiveControlsAutoHide playerRef={player} />
            </LiveVideoSkin>
            {showAbsoluteTime && <LiveAbsoluteTimeDisplay startedAt={startedAt} />}
            <LiveCatchUpSpeedReset />
          </I18nProvider>
        </LiveVideoJsPlayer>
      ) : (
        <VideoJsPlayer title={video.title} poster={videoPoster}>
          <I18nProvider locale={locale}>
            <VideoSkin
              className={
                `${videoTheaterMode
                  ? classes.mediaPlayerTheaterMode
                  : classes.mediaPlayer} ${classes.controlsHost}`
              }
              style={skinStyle}
              bookmarks={noteBookmarks}
              ranges={breaks}
              customControls={
                <PlayerCustomControls
                  showChatControl={video.status === ArchiveStatus.Completed && !!video.chat_path}
                  onGoToTime={() => { setSleepTimerOpen(false); setGoToTimeOpen((open) => !open); }}
                  extra={
                    <>
                      {audioCopyUrl && (
                        <AudioOnlyButton
                          active={audioOnly}
                          available={audioOnlyAvailable}
                          onToggle={() => {
                            const el = player.current;
                            if (el && hasInitializedPlaybackTime.current) {
                              switchFrom.current = { time: el.currentTime, playing: !el.paused };
                            }
                            setAudioOnlyPreferred(!audioOnlyPreferred);
                          }}
                        />
                      )}
                      <SleepTimerButton
                        timer={sleepTimer}
                        onClick={() => { setGoToTimeOpen(false); setSleepTimerOpen((open) => !open); }}
                      />
                    </>
                  }
                />
              }
            >
              {useHls ? (
                <HlsJsVideo {...mediaProps}>
                  {chapterSrc && (
                    <track kind="chapters" src={chapterSrc} default />
                  )}
                  {thumbnailsSrc && (
                    <track kind="metadata" label="thumbnails" src={thumbnailsSrc} default />
                  )}
                </HlsJsVideo>
              ) : (
                <Video {...mediaProps}>
                  {chapterSrc && (
                    <track kind="chapters" src={chapterSrc} default />
                  )}
                  {thumbnailsSrc && (
                    <track kind="metadata" label="thumbnails" src={thumbnailsSrc} default />
                  )}
                </Video>
              )}
              {audioOnly && <AudioOnlyOverlay poster={videoPoster} />}
              <SkipIntroButton playerRef={player} detectedStart={introStart} />
              <SkipBreakButton playerRef={player} breaks={breaks} />
              <HoldToSpeed playerRef={player} />
              <VodControlsAutoHide playerRef={player} panelOpen={goToTimeOpen || sleepTimerOpen} />
              {goToTimeOpen && <GoToTimePanel playerRef={player} onClose={closeGoToTime} />}
              {sleepTimerOpen && (
                <SleepTimerPanel
                  playerRef={player}
                  chapters={video.edges?.chapters}
                  timer={sleepTimer}
                  setTimer={setSleepTimer}
                  onClose={closeSleepTimer}
                />
              )}
            </VideoSkin>
            {showAbsoluteTime && <AbsoluteTimeDisplay startedAt={startedAt} />}
          </I18nProvider>
        </VideoJsPlayer>
      )}
    </div>
  );
}

export default VideoPlayer;
