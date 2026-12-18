// What the players of a Drive file share (docs/drive-plan.md, *The viewer*,
// *Files in notes*): the viewer's video and audio stages and a note's
// players in place. No React, no DOM of its own.

/** The speeds the Speed button goes round. */
export const SPEEDS = [1, 1.5, 2, 0.5];
export const nextSpeed = (speed: number): number => SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length];
/** How far J and L go. */
export const SKIP_SECS = 10;

/** The types a player says outright it cannot play, by extension: asked
 *  before a Mac downloads the whole file to find out. */
const SAID_TYPES: Record<string, string> = { webm: "video/webm", ogg: "audio/ogg", flac: "audio/flac" };

/** Whether this device's player says it cannot play a file of `type`. */
export function saysCantPlay(tag: "video" | "audio", type: string): boolean {
  const said = SAID_TYPES[type.toLowerCase()];
  return said !== undefined && document.createElement(tag).canPlayType(said) === "";
}

/* One plays at a time: a player that starts stops whichever was playing. */
let playing: HTMLMediaElement | null = null;

/** Hold a player to the rule. Returns what lets it go. */
export function oneAtATime(media: HTMLMediaElement): () => void {
  const started = () => {
    if (playing && playing !== media && !playing.paused) playing.pause();
    playing = media;
  };
  media.addEventListener("play", started);
  return () => {
    media.removeEventListener("play", started);
    if (playing === media) playing = null;
  };
}
