// An HTML file of the Drive is shown as its page (docs/drive.md, *The
// viewer*), and never with anything of the app's: its markup comes from
// whoever uploaded it, person or agent. So every frame it is drawn in
// carries this sandbox as its attribute, and every answer that serves it as
// a page carries it as its policy (`sandbox <this>`): the worker's
// (driveBytes.ts), the Mac's own scheme (src-tauri/src/cloud.rs,
// `drive_page`) and the iPhone's (DriveViewerWeb.swift). Change all.
//
// What it lets a page do: run its scripts, send its forms, and open a link
// in a window of its own, which is an ordinary one (escaping the sandbox),
// so a site it links to works as it does anywhere. What it leaves out is
// what keeps the page apart: its origin is nobody's (no `allow-same-origin`),
// so it reads no storage and is sent no sign-in, and it cannot move the
// window it is shown in (no `allow-top-navigation`).

export const DRIVE_PAGE_SANDBOX = "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox";
