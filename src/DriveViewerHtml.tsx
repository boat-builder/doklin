// The viewer's stage for an HTML file (docs/drive.md, *The viewer*): its
// page, on a sheet that fills the stage between the buttons that go to the
// files beside it, white behind it as a browser's is.
//
// The markup is whoever uploaded it, person or agent, so it is drawn only
// in a frame under the Drive's page sandbox (src/drivePage.ts), from an
// address that serves it under the same (`Drive.page`): a browser's view
// link, a Mac's own scheme over its cached copy. Its scripts run and it
// loads what it likes from the web, under an origin that is nobody's: it
// reaches nothing of the app, the workspace or anybody's sign-in, and it
// cannot move the window. A link it opens in a new window opens in one of
// the browser's own.
//
// The app cannot see into the frame. A press in the page is known only by
// the window giving its focus to the frame, and puts away what lies over
// the viewer (the Versions menu) as a press anywhere else does. While the
// page has the keys they are its own; the viewer's are back once something
// of the viewer is pressed.

import { useEffect, useRef, useState } from "react";
import { backend } from "./backend";
import { pressedOutside } from "./dismiss";
import { DRIVE_PAGE_SANDBOX } from "./drivePage";
import { Arriving, StageSays, sentence, useArriving, type StageProps } from "./DriveViewerParts";

export default function DriveViewerHtml({ root, file, at, onShown }: StageProps) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const arriving = useArriving(root, at);
  const [src, setSrc] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const drive = backend.drive;
    if (!drive) return;
    let live = true;
    setError(null);
    drive.page(root, at).then(
      (url) => live && setSrc(url),
      (e) => live && setError(sentence(e)),
    );
    return () => {
      live = false;
    };
    // `at` is named by its parts: the same version read again is the same.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, at.space, at.file, at.version, attempt]);

  // A press in the page: the window's focus has gone into the frame.
  useEffect(() => {
    const onBlur = () => {
      const frame = frameRef.current;
      if (frame && document.activeElement === frame) pressedOutside(frame);
    };
    window.addEventListener("blur", onBlur);
    return () => window.removeEventListener("blur", onBlur);
  }, []);

  if (error) {
    return (
      <div className="dv-fill">
        <StageSays text={error} onRetry={() => setAttempt((n) => n + 1)} />
      </div>
    );
  }
  return (
    <div className="dv-fill">
      {src ? (
        <iframe
          ref={frameRef}
          className="dv-html"
          title={file.name}
          src={src}
          sandbox={DRIVE_PAGE_SANDBOX}
          data-testid="dv-html"
          // The page is on the screen; a link it follows inside the frame
          // loads again, which says nothing new.
          onLoad={onShown}
        />
      ) : (
        <Arriving arriving={arriving} />
      )}
    </div>
  );
}
