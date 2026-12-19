var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
var __generator = (this && this.__generator) || function (thisArg, body) {
    var _ = { label: 0, sent: function() { if (t[0] & 1) throw t[1]; return t[1]; }, trys: [], ops: [] }, f, y, t, g = Object.create((typeof Iterator === "function" ? Iterator : Object).prototype);
    return g.next = verb(0), g["throw"] = verb(1), g["return"] = verb(2), typeof Symbol === "function" && (g[Symbol.iterator] = function() { return this; }), g;
    function verb(n) { return function (v) { return step([n, v]); }; }
    function step(op) {
        if (f) throw new TypeError("Generator is already executing.");
        while (g && (g = 0, op[0] && (_ = 0)), _) try {
            if (f = 1, y && (t = op[0] & 2 ? y["return"] : op[0] ? y["throw"] || ((t = y["return"]) && t.call(y), 0) : y.next) && !(t = t.call(y, op[1])).done) return t;
            if (y = 0, t) op = [op[0] & 2, t.value];
            switch (op[0]) {
                case 0: case 1: t = op; break;
                case 4: _.label++; return { value: op[1], done: false };
                case 5: _.label++; y = op[1]; op = [0]; continue;
                case 7: op = _.ops.pop(); _.trys.pop(); continue;
                default:
                    if (!(t = _.trys, t = t.length > 0 && t[t.length - 1]) && (op[0] === 6 || op[0] === 2)) { _ = 0; continue; }
                    if (op[0] === 3 && (!t || (op[1] > t[0] && op[1] < t[3]))) { _.label = op[1]; break; }
                    if (op[0] === 6 && _.label < t[1]) { _.label = t[1]; t = op; break; }
                    if (t && _.label < t[2]) { _.label = t[2]; _.ops.push(op); break; }
                    if (t[2]) _.ops.pop();
                    _.trys.pop(); continue;
            }
            op = body.call(thisArg, _);
        } catch (e) { op = [6, e]; y = 0; } finally { f = t = 0; }
        if (op[0] & 5) throw op[1]; return { value: op[0] ? op[1] : void 0, done: true };
    }
};
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
// @ts-expect-error node builtins have no types in this project (this file sits outside the app's tsconfig)
import { readFileSync } from "node:fs";
// @ts-expect-error process is a nodejs global
var host = process.env.TAURI_DEV_HOST;
// The worker's version integer, the oldest one a private library is made
// on, and the runtime date wrangler.toml pins,
// parsed out of cloud-worker/src/version.ts and served to the app as
// `virtual:cloud-worker-version`. Parsed,
// never mirrored — the same rule src-tauri/build.rs follows for the Rust
// side — so the update badge and the setup prompt can't drift from the
// worker they describe.
var VERSION_FILE = new URL("./cloud-worker/src/version.ts", import.meta.url);
var VIRTUAL_ID = "virtual:cloud-worker-version";
var RESOLVED_ID = "\0" + VIRTUAL_ID;
function cloudWorkerVersion() {
    var constant = function (src, name, kind) {
        var re = kind === "int"
            ? new RegExp("^export const ".concat(name, " = (\\d+);$"), "m")
            : new RegExp("^export const ".concat(name, " = \"([^\"]+)\";$"), "m");
        var m = src.match(re);
        if (!m)
            throw new Error("cloud-worker/src/version.ts has no `export const ".concat(name, " = \u2026;` line"));
        return kind === "int" ? m[1] : JSON.stringify(m[1]);
    };
    return {
        name: "doklin:cloud-worker-version",
        resolveId: function (id) {
            return id === VIRTUAL_ID ? RESOLVED_ID : null;
        },
        load: function (id) {
            if (id !== RESOLVED_ID)
                return null;
            this.addWatchFile(decodeURIComponent(VERSION_FILE.pathname));
            var src = readFileSync(VERSION_FILE, "utf8");
            return [
                "export const WORKER_VERSION = ".concat(constant(src, "WORKER_VERSION", "int"), ";"),
                "export const LIBRARIES_FROM = ".concat(constant(src, "LIBRARIES_FROM", "int"), ";"),
                "export const COMPATIBILITY_DATE = ".concat(constant(src, "COMPATIBILITY_DATE", "string"), ";"),
                "",
            ].join("\n");
        },
    };
}
// https://vite.dev/config/
export default defineConfig(function () { return __awaiter(void 0, void 0, void 0, function () {
    return __generator(this, function (_a) {
        return [2 /*return*/, ({
                plugins: [react(), cloudWorkerVersion()],
                // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
                //
                // 1. prevent Vite from obscuring rust errors
                clearScreen: false,
                // 2. tauri expects a fixed port, fail if that port is not available
                server: {
                    port: 1420,
                    strictPort: true,
                    host: host || false,
                    hmr: host
                        ? {
                            protocol: "ws",
                            host: host,
                            port: 1421,
                        }
                        : undefined,
                    watch: {
                        // 3. tell Vite to ignore watching `src-tauri`
                        ignored: ["**/src-tauri/**"],
                    },
                },
            })];
    });
}); });
