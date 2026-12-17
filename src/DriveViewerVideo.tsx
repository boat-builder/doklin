// The viewer's stage for a video (docs/drive-plan.md, *The viewer*): a
// `<video>` over its preview, playing as it opens with the sound as it was
// last left, under controls of the viewer's own. ← and → are the folder's,
// so they never seek: J and L do.
//
// A Mac plays the copy its engine keeps, so the whole file arrives first
// ("Loading 12 of 48 MB"); a browser plays a view link by ranges. A video
// the player cannot play is told to the viewer, which shows the file's card.

import { useCallback, useEffect, useRef, useState } from "react";
import { backend } from "./backend";
import { thumbSrc } from "./drive";
import {
  FULL_SCREEN,
  LEAVE_FULL_SCREEN,
  LOOP,
  MUTE,
  PLAY,
  PLAY_OR_PAUSE,
  POSITION,
  SPEED,
  UNMUTE,
  VOLUME,
  clockWords,
  couldntShow,
  speedWords,
} from "./driveWords";
import { Arriving, Ic, StageSays, keep, kept, sentence, useArriving, useSize, type StageProps } from "./DriveViewerParts";

const SPEEDS = [1, 1.5, 2, 0.5];
const SKIP_SECS = 10;
// How long the controls stay over a playing video the pointer has left alone.
const IDLE_MS = 2500;
// The box is never wider than this, and keeps this much of the stage free.
const MAX_W = 1000;
const MARGIN = { side: 56, top: 24, bottom: 24 };

/** The types a player says outright it cannot play, by extension: asked
 *  before a Mac downloads the whole file to find out. */
const SAID_TYPES: Record<string, string> = { webm: "video/webm" };

type FullScreenDoc = Document & { webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => void };
type FullScreenEl = HTMLElement & { webkitRequestFullscreen?: () => void };
type FullScreenVideo = HTMLVideoElement & { webkitEnterFullscreen?: () => void; webkitSupportsFullscreen?: boolean };

const fullScreenOf = (): Element | null => {
  const doc = document as FullScreenDoc;
  return doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
};

export default function DriveViewerVideo({ root, file, at, thumb, keys, onShown, onCant }: StageProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const stage = useSize(stageRef);
  const arriving = useArriving(root, at);
  const [src, setSrc] = useState<string | null>(null);
  const [poster, setPoster] = useState<string | null>(thumbSrc(thumb));
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [shape, setShape] = useState<{ w: number; h: number }>(thumb.w && thumb.h ? { w: thumb.w, h: thumb.h } : { w: 16, h: 9 });
  const [started, setStarted] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [time, setTime] = useState(0);
  const [length, setLength] = useState(0);
  const [muted, setMuted] = useState(() => kept("muted") === "1");
  const [volume, setVolume] = useState(() => {
    const v = parseFloat(kept("volume") ?? "");
    return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1;
  });
  const [speed, setSpeed] = useState(1);
  const [loop, setLoop] = useState(false);
  const [full, setFull] = useState(false);
  const [idle, setIdle] = useState(false);
  // The sound was turned off only so the video could start: not the
  // person's choice, so not kept.
  const hushed = useRef(false);
  // While the position is dragged, the knob follows the hand, not the film.
  const scrubbing = useRef(false);

  useEffect(() => {
    const drive = backend.drive;
    if (!drive) return;
    let live = true;
    setError(null);
    const said = SAID_TYPES[file.type.toLowerCase()];
    if (said && document.createElement("video").canPlayType(said) === "") {
      onCant("play");
      return;
    }
    if (thumb.state === "made") {
      void drive.preview(root, at.space, at.file, at.version).then(
        (url) => live && url && setPoster(url),
        () => {},
      );
    }
    drive.show(root, at).then(
      (shown) => live && setSrc(shown.url),
      (e) => live && setError(sentence(e)),
    );
    return () => {
      live = false;
    };
    // `at` is named by its parts: the same version read again is the same.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, at.space, at.file, at.version, thumb.state, attempt]);

  // Play as it opens. A browser that lets nothing start with sound lets it
  // start without; one that lets nothing start at all waits for Play.
  const start = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    void video.play().catch(() => {
      if (video.muted) return;
      video.muted = true;
      hushed.current = true;
      setMuted(true);
      void video.play().catch(() => {
        video.muted = false;
        hushed.current = false;
        setMuted(kept("muted") === "1");
      });
    });
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = muted;
    video.volume = volume;
    video.playbackRate = speed;
    video.loop = loop;
  }, [muted, volume, speed, loop, src]);

  const toggle = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused || video.ended) {
      if (video.ended) video.currentTime = 0;
      void video.play().catch(() => {});
    } else video.pause();
  }, []);

  const skip = useCallback((by: number) => {
    const video = videoRef.current;
    if (!video || !Number.isFinite(video.duration)) return;
    video.currentTime = Math.min(video.duration, Math.max(0, video.currentTime + by));
    setTime(video.currentTime);
  }, []);

  const toggleMute = useCallback(() => {
    hushed.current = false;
    setMuted((was) => {
      keep("muted", was ? "0" : "1");
      return !was;
    });
  }, []);

  const changeVolume = (v: number) => {
    hushed.current = false;
    setVolume(v);
    keep("volume", String(v));
    // Sound turned up is sound wanted.
    if (v > 0 && muted) {
      setMuted(false);
      keep("muted", "0");
    }
  };

  const toggleFull = useCallback(() => {
    const doc = document as FullScreenDoc;
    if (fullScreenOf()) {
      if (doc.exitFullscreen) void doc.exitFullscreen().catch(() => {});
      else doc.webkitExitFullscreen?.();
      return;
    }
    const box = boxRef.current as FullScreenEl | null;
    const video = videoRef.current as FullScreenVideo | null;
    if (!box || !video) return;
    // The box, so the viewer's controls come along; where a web view lets
    // only a video fill the screen, the video with the system's.
    if (box.requestFullscreen) void box.requestFullscreen().catch(() => video.webkitEnterFullscreen?.());
    else if (box.webkitRequestFullscreen) box.webkitRequestFullscreen();
    else video.webkitEnterFullscreen?.();
  }, []);

  useEffect(() => {
    const changed = () => setFull(fullScreenOf() === boxRef.current);
    document.addEventListener("fullscreenchange", changed);
    document.addEventListener("webkitfullscreenchange", changed);
    return () => {
      document.removeEventListener("fullscreenchange", changed);
      document.removeEventListener("webkitfullscreenchange", changed);
    };
  }, []);

  useEffect(() => {
    keys.current = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return false;
      const key = e.key.toLowerCase();
      if (key === " " || key === "k") {
        // Space on a button presses the button.
        if (key === " " && (e.target as HTMLElement | null)?.closest?.("button")) return false;
        toggle();
      } else if (key === "j") skip(-SKIP_SECS);
      else if (key === "l") skip(SKIP_SECS);
      else if (key === "m") toggleMute();
      else if (key === "f") toggleFull();
      else return false;
      return true;
    };
    return () => {
      keys.current = null;
    };
  }, [keys, toggle, skip, toggleMute, toggleFull]);

  // The controls leave a playing video the pointer has left alone.
  const idleTimer = useRef<number | null>(null);
  const stir = useCallback(() => {
    setIdle(false);
    if (idleTimer.current !== null) window.clearTimeout(idleTimer.current);
    idleTimer.current = window.setTimeout(() => setIdle(true), IDLE_MS);
  }, []);
  useEffect(
    () => () => {
      if (idleTimer.current !== null) window.clearTimeout(idleTimer.current);
    },
    [],
  );

  if (error) {
    return (
      <div className="dv-fill" ref={stageRef}>
        <StageSays text={error} onRetry={() => setAttempt((n) => n + 1)} />
      </div>
    );
  }

  // As large as the stage lets it be, in the video's own shape.
  const ratio = shape.w / shape.h;
  const roomW = Math.min(MAX_W, Math.max(1, stage.w - MARGIN.side * 2));
  const roomH = Math.max(1, stage.h - MARGIN.top - MARGIN.bottom);
  const w = Math.floor(Math.min(roomW, roomH * ratio));
  const h = Math.floor(w / ratio);
  const hidden = playing && idle && !waiting;

  return (
    <div className="dv-fill dv-video" ref={stageRef}>
      <div
        ref={boxRef}
        className={`dv-video-box${hidden ? " is-idle" : ""}${full ? " is-full" : ""}`}
        style={full ? undefined : { width: w, height: h, visibility: stage.w > 0 ? "visible" : "hidden" }}
        onPointerMove={stir}
        onPointerDown={stir}
        onFocus={stir}
      >
        {poster && !started && <img className="dv-video-poster" src={poster} alt="" draggable={false} />}
        {src && (
          <video
            ref={videoRef}
            key={src}
            src={src}
            playsInline
            preload="auto"
            aria-label={file.name}
            onClick={toggle}
            onDoubleClick={toggleFull}
            onLoadedMetadata={(e) => {
              const video = e.currentTarget;
              // A film whose picture this player cannot decode plays as sound alone.
              if (!video.videoWidth || !video.videoHeight) {
                onCant("play");
                return;
              }
              setShape({ w: video.videoWidth, h: video.videoHeight });
              setLength(Number.isFinite(video.duration) ? video.duration : 0);
              onShown();
              start();
              stir();
            }}
            onDurationChange={(e) => setLength(Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : 0)}
            onTimeUpdate={(e) => !scrubbing.current && setTime(e.currentTarget.currentTime)}
            onPlay={() => setPlaying(true)}
            onPlaying={() => {
              setStarted(true);
              setWaiting(false);
            }}
            onPause={() => setPlaying(false)}
            onEnded={() => setPlaying(false)}
            onWaiting={() => setWaiting(true)}
            onCanPlay={() => setWaiting(false)}
            onSeeked={() => setStarted(true)}
            onError={(e) => {
              const code = e.currentTarget.error?.code;
              // 2 is the connection's failure; 3 and 4 the player's own.
              if (code === 2) setError(couldntShow(file.name));
              else onCant("play");
            }}
          />
        )}

        {!src && <Arriving arriving={arriving} over />}
        {src && waiting && <span className="dv-ring is-turning is-large" aria-hidden />}

        {src && !playing && !waiting && (
          <button type="button" className="dv-video-play" aria-label={PLAY} onClick={toggle}>
            <Ic name="play" size={30} />
          </button>
        )}

        {src && (
          <div className="dv-video-bar">
            <button type="button" className="dv-vbtn" aria-label={PLAY_OR_PAUSE} onClick={toggle}>
              <Ic name={playing ? "pause" : "play"} />
            </button>
            <span className="dv-video-time">
              {clockWords(time)} / {clockWords(length)}
            </span>
            <input
              className="dv-range"
              type="range"
              aria-label={POSITION}
              aria-valuetext={clockWords(time)}
              min={0}
              max={length || 0}
              step="any"
              value={Math.min(time, length || 0)}
              style={{ ["--dv-part" as string]: `${length ? (time / length) * 100 : 0}%` }}
              onPointerDown={() => (scrubbing.current = true)}
              onPointerUp={() => (scrubbing.current = false)}
              onChange={(e) => {
                const to = Number(e.currentTarget.value);
                setTime(to);
                if (videoRef.current) videoRef.current.currentTime = to;
              }}
            />
            <span className="dv-video-sound">
              <button type="button" className={`dv-vbtn${muted ? " is-on" : ""}`} aria-label={muted ? UNMUTE : MUTE} aria-pressed={muted} onClick={toggleMute}>
                <Ic name={muted || volume === 0 ? "muted" : "sound"} />
              </button>
              <input
                className="dv-range is-volume"
                type="range"
                aria-label={VOLUME}
                min={0}
                max={1}
                step={0.05}
                value={muted ? 0 : volume}
                style={{ ["--dv-part" as string]: `${(muted ? 0 : volume) * 100}%` }}
                onChange={(e) => changeVolume(Number(e.currentTarget.value))}
              />
            </span>
            <button
              type="button"
              className="dv-vbtn"
              aria-label={`${SPEED}: ${speedWords(speed)}`}
              onClick={() => setSpeed((was) => SPEEDS[(SPEEDS.indexOf(was) + 1) % SPEEDS.length])}
            >
              {speedWords(speed)}
            </button>
            <button type="button" className={`dv-vbtn${loop ? " is-on" : ""}`} aria-label={LOOP} aria-pressed={loop} onClick={() => setLoop((was) => !was)}>
              <Ic name="loop" />
            </button>
            <button type="button" className="dv-vbtn" aria-label={full ? LEAVE_FULL_SCREEN : FULL_SCREEN} onClick={toggleFull}>
              <Ic name={full ? "unfull" : "full"} />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
