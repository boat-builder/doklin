// The viewer's stage for an audio file (docs/drive-plan.md, *The viewer*):
// the kind's tile, the name, and a player under it: play and pause (Space,
// K), the position, back and on 10 seconds (J, L), mute (M), speed. It does
// not play as it opens. A file the player cannot play is told to the
// viewer, which shows the file's card.
//
// The speeds, the skip and the one-plays-at-a-time rule are the players'
// own (driveMedia.ts), shared with the video stage and a note's audio line.

import { useCallback, useEffect, useRef, useState } from "react";
import { backend } from "./backend";
import { extLabel } from "./drive";
import { DRIVE_ICON_PATHS, noteKindIcon } from "./driveIconPaths";
import { SKIP_SECS, nextSpeed, oneAtATime, saysCantPlay } from "./driveMedia";
import { MUTE, PLAY_OR_PAUSE, POSITION, SPEED, UNMUTE, clockWords, couldntShow, kindLine, speedWords } from "./driveWords";
import "./styles/driveEmbed.css";
import { Arriving, Ic, StageSays, keep, kept, sentence, useArriving, type StageProps } from "./DriveViewerParts";

export default function DriveViewerAudio({ root, file, at, size, keys, onShown, onCant }: StageProps) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [length, setLength] = useState(0);
  const [muted, setMuted] = useState(() => kept("muted") === "1");
  const [speed, setSpeed] = useState(1);
  const arriving = useArriving(root, at);
  // While the position is dragged, the knob follows the hand, not the file.
  const scrubbing = useRef(false);

  useEffect(() => {
    const drive = backend.drive;
    if (!drive) return;
    let live = true;
    setError(null);
    if (saysCantPlay("audio", file.type)) {
      onCant("play");
      return;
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
  }, [root, at.space, at.file, at.version, attempt]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.muted = muted;
    audio.playbackRate = speed;
  }, [muted, speed, src]);

  useEffect(() => {
    const audio = audioRef.current;
    return audio ? oneAtATime(audio) : undefined;
  }, [src]);

  const toggle = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused || audio.ended) {
      if (audio.ended) audio.currentTime = 0;
      void audio.play().catch(() => {});
    } else audio.pause();
  }, []);
  const skip = useCallback((by: number) => {
    const audio = audioRef.current;
    if (!audio || !Number.isFinite(audio.duration)) return;
    audio.currentTime = Math.min(audio.duration, Math.max(0, audio.currentTime + by));
    setTime(audio.currentTime);
  }, []);
  const toggleMute = useCallback(() => {
    setMuted((was) => {
      keep("muted", was ? "0" : "1");
      return !was;
    });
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
      else return false;
      return true;
    };
    return () => {
      keys.current = null;
    };
  }, [keys, toggle, skip, toggleMute]);

  if (error !== null) {
    return (
      <div className="dv-fill">
        <StageSays text={error} onRetry={() => setAttempt((n) => n + 1)} />
      </div>
    );
  }
  return (
    <div className="dv-fill">
      <div className="dv-audio" data-testid="drive-viewer-audio">
        <span className={`drive-embed-tile is-large k-${file.kind}`} aria-hidden>
          <svg className="drive-embed-ic" width={30} height={30} viewBox="0 0 16 16">
            <path d={DRIVE_ICON_PATHS[noteKindIcon(file.kind)]} />
          </svg>
          <span className="drive-embed-ext">{extLabel(file)}</span>
        </span>
        <div>
          <div className="dv-none-name">{file.name}</div>
          <div className="dv-none-kind">{kindLine(file.kind, file.type, size)}</div>
        </div>
        {src ? (
          <div className="dv-audio-bar">
            <audio
              ref={audioRef}
              src={src}
              preload="metadata"
              onLoadedMetadata={(e) => {
                setLength(Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : 0);
                onShown();
              }}
              onDurationChange={(e) => setLength(Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : 0)}
              onTimeUpdate={(e) => !scrubbing.current && setTime(e.currentTarget.currentTime)}
              onPlay={() => setPlaying(true)}
              onPause={() => setPlaying(false)}
              onEnded={() => setPlaying(false)}
              onError={(e) => {
                // 2 is the connection's failure; 3 and 4 the player's own.
                if (e.currentTarget.error?.code === 2) setError(couldntShow(file.name));
                else onCant("play");
              }}
            />
            <button type="button" className="dv-audio-play" aria-label={PLAY_OR_PAUSE} onClick={toggle}>
              <Ic name={playing ? "pause" : "play"} size={18} />
            </button>
            <span className="dv-video-time">
              {clockWords(time)} / {clockWords(length)}
            </span>
            <input
              className="dv-range dv-audio-range"
              type="range"
              aria-label={POSITION}
              min={0}
              max={length || 0}
              step={0.05}
              value={Math.min(time, length || 0)}
              style={{ ["--dv-part" as string]: `${length > 0 ? (time / length) * 100 : 0}%` }}
              onPointerDown={() => (scrubbing.current = true)}
              onPointerUp={() => (scrubbing.current = false)}
              onChange={(e) => {
                const to = Number(e.currentTarget.value);
                setTime(to);
                if (audioRef.current) audioRef.current.currentTime = to;
              }}
            />
            <button type="button" className="dv-btn is-ghost is-icon" aria-label={muted ? UNMUTE : MUTE} aria-pressed={muted} onClick={toggleMute}>
              <Ic name={muted ? "muted" : "sound"} />
            </button>
            <button type="button" className="dv-btn is-ghost dv-audio-speed" aria-label={SPEED} onClick={() => setSpeed(nextSpeed)}>
              {speedWords(speed)}
            </button>
          </div>
        ) : (
          <Arriving arriving={arriving} />
        )}
      </div>
    </div>
  );
}
