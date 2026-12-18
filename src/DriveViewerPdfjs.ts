// pdf.js, and everything of it the viewer uses: a chunk of its own, loaded
// when a PDF is first opened (DriveViewerPdf.tsx imports this file with
// `import()`, and nothing else may import it).
//
// The reader never gets an address to load: it reads the file by ranges the
// viewer hands it, which come through `backend.drive.read`, so no Drive
// bytes are fetched by it, framed or navigated to (docs/drive-plan.md,
// *Downloads*). What it does load by itself are its own files, which ship
// with the app: its worker, the fonts a PDF may name without carrying
// them, the character maps of CJK text and the decoders of two image
// formats. Vite gives each a name by its content, so they are looked up by
// the name the reader asks for.

import {
  GlobalWorkerOptions,
  InvalidPDFException,
  PDFDataRangeTransport,
  PasswordException,
  RenderingCancelledException,
  TextLayer,
  fetchData,
  getDocument,
  type PDFDocumentProxy,
} from "pdfjs-dist";
import workerSrc from "pdfjs-dist/build/pdf.worker.min.mjs?url";

GlobalWorkerOptions.workerSrc = workerSrc;

const OWN = import.meta.glob<string>(
  [
    "../node_modules/pdfjs-dist/cmaps/*.bcmap",
    "../node_modules/pdfjs-dist/standard_fonts/*.{pfb,ttf}",
    "../node_modules/pdfjs-dist/wasm/{jbig2,openjpeg,qcms_bg}.wasm",
  ],
  // Never written into the script as `data:`: the browser version's page
  // may load from its own domain alone (cloud-worker/web/_headers).
  { query: "?url&no-inline", import: "default", eager: true },
);

/** The reader's own files, each by the name it asks for under its kind. */
const FOLDERS: Record<string, string> = { cMapUrl: "cmaps", standardFontDataUrl: "standard_fonts", wasmUrl: "wasm" };
const addresses = new Map(
  Object.entries(OWN).map(([path, url]) => [path.slice(path.indexOf("/pdfjs-dist/") + "/pdfjs-dist/".length), url]),
);

/** What the reader asks its files through (`BinaryDataFactory`): the
 *  loading is its own (`fetchData`), of this app's files and no other. */
class OwnFiles {
  async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
    const url = addresses.get(`${FOLDERS[kind]}/${filename}`);
    if (!url) throw new Error(`The PDF reader has no ${filename}.`);
    return (await fetchData(url, "bytes")) as Uint8Array;
  }
}

// One request of the domain's day a range (*Links for other tools*, the
// trap): the reader asks for 4 MB at a time, so most PDFs are one or two.
const RANGE_BYTES = 4 * 1024 * 1024;

class Ranges extends PDFDataRangeTransport {
  #gone = false;
  constructor(
    length: number,
    private readonly read: (start: number, end: number) => Promise<Uint8Array>,
    private readonly failed: (e: unknown) => void,
  ) {
    super(length, null);
  }
  requestDataRange(begin: number, end: number): void {
    this.read(begin, end).then(
      (chunk) => {
        if (!this.#gone) this.onDataRange(begin, chunk);
      },
      (e) => {
        if (!this.#gone) this.failed(e);
      },
    );
  }
  abort(): void {
    this.#gone = true;
  }
}

export type OpenPdf = { doc: PDFDocumentProxy; close: () => void };

/** Open a PDF of `length` bytes, read by ranges through `read`. A range
 *  that fails is told to `failed`: the reader itself would wait for ever. */
export async function openPdf(
  length: number,
  read: (start: number, end: number) => Promise<Uint8Array>,
  failed: (e: unknown) => void,
): Promise<OpenPdf> {
  const task = getDocument({
    range: new Ranges(length, read, failed),
    rangeChunkSize: RANGE_BYTES,
    disableAutoFetch: true,
    disableStream: true,
    // The fonts that ship with the app, on every device the same.
    useSystemFonts: false,
    useWorkerFetch: false,
    BinaryDataFactory: OwnFiles,
    // A PDF's own scripts and forms are not run or filled in.
    enableXfa: false,
  });
  const doc = await task.promise;
  return { doc, close: () => void task.destroy().catch(() => {}) };
}

/** Why a PDF did not open, when it is the file's own doing. */
export function whyNot(e: unknown): "locked" | "damaged" | null {
  if (e instanceof PasswordException) return "locked";
  if (e instanceof InvalidPDFException) return "damaged";
  return null;
}

export const cancelled = (e: unknown): boolean => e instanceof RenderingCancelledException;

export { TextLayer };
