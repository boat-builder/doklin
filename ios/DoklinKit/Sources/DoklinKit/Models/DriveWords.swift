// The Drive's words, the same on the Mac, in a browser and on the iPhone
// (docs/drive.md, *Replacing a file*, *What the apps show*, *The
// viewer*): this file ⇄ src/driveWords.ts, change both. A refusal the
// worker words is said in the worker's sentence (rule 8); these are the
// app's own: questions, notes, labels. A time is said as the app says
// times; a size as `sizeWords` says it. Where the Mac and a browser differ
// (`mac` in src/driveWords.ts), the iPhone has words of its own
// (`DriveDevice.phone`), as the contract gives them.

import Foundation

/// Which app is speaking, where the words differ.
public enum DriveDevice: Sendable {
    case mac
    case browser
    case phone
}

public enum DriveWords {
    /* ---------- Sizes and times ---------- */

    /// A size as the Drive says it: "24 KB", "1.4 GB".
    public static func sizeWords(_ n: Int) -> String { UsageWords.bytes(n) }

    static func plural(_ n: Int, _ one: String, _ many: String? = nil) -> String {
        "\(n) \(n == 1 ? one : (many ?? one + "s"))"
    }

    /// A time as a sentence of the Drive says it: "just now", "12 minutes
    /// ago", "3 hours ago", "yesterday", "12 days ago". Never a capital.
    public static func timeWords(_ ms: Int, now: Int = Clock.now) -> String {
        let secs = max(0, Int((Double(now - ms) / 1000).rounded()))
        if secs < 45 { return "just now" }
        let mins = Int((Double(secs) / 60).rounded())
        if mins < 60 { return "\(plural(mins, "minute")) ago" }
        let hours = Int((Double(mins) / 60).rounded())
        if hours < 24 { return "\(plural(hours, "hour")) ago" }
        let days = Int((Double(hours) / 24).rounded())
        if days == 1 { return "yesterday" }
        if days < 60 { return "\(days) days ago" }
        if days < 365 { return "\(Int((Double(days) / 30).rounded())) months ago" }
        return "\(plural(Int((Double(days) / 365).rounded()), "year")) ago"
    }

    static let months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
    static let weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]

    /// A time as a column of the list says it: "Just now", "12 min ago",
    /// "Today", "Yesterday", "Monday", "3 Dec", "3 Dec 2025".
    public static func whenWords(_ ms: Int, now: Int = Clock.now, calendar: Calendar = .current) -> String {
        let secs = max(0, Int((Double(now - ms) / 1000).rounded()))
        if secs < 45 { return "Just now" }
        if secs < 3570 { return "\(Int((Double(secs) / 60).rounded())) min ago" }
        let at = Date(timeIntervalSince1970: Double(ms) / 1000)
        let today = Date(timeIntervalSince1970: Double(now) / 1000)
        let midnight = calendar.startOfDay(for: today)
        if at >= midnight { return "Today" }
        if at >= midnight.addingTimeInterval(-86_400) { return "Yesterday" }
        if at >= midnight.addingTimeInterval(-6 * 86_400) { return weekdays[calendar.component(.weekday, from: at) - 1] }
        let day = "\(calendar.component(.day, from: at)) \(months[calendar.component(.month, from: at) - 1])"
        let year = calendar.component(.year, from: at)
        return year == calendar.component(.year, from: today) ? day : "\(day) \(year)"
    }

    /* ---------- What a file is ---------- */

    static let typeNames: [String: String] = [
        "pdf": "PDF", "fig": "Figma file", "key": "Keynote", "sketch": "Sketch file", "psd": "Photoshop file", "ai": "Illustrator file",
        "doc": "Word document", "docx": "Word document", "pages": "Pages document",
    ]
    static let typeCase: [String: String] = ["webp": "WebP", "jpg": "JPEG", "jpeg": "JPEG"]

    /// What a file is, in words: "SVG image", "PDF", "Figma file", "Video".
    public static func kindWords(_ kind: DriveKind, _ type: String) -> String {
        if let named = typeNames[type.lowercased()] { return named }
        let ext = typeCase[type.lowercased()] ?? type.uppercased()
        switch kind {
        case .image, .vector: return ext.isEmpty ? "Image" : "\(ext) image"
        case .pdf: return "PDF"
        case .video: return "Video"
        case .audio: return "Audio"
        case .design: return ext.isEmpty ? "Design file" : "\(ext) design file"
        case .text: return ext.isEmpty ? "Document" : "\(ext) file"
        case .sheet: return "Spreadsheet"
        case .slides: return "Presentation"
        case .archive: return ext.isEmpty ? "Archive" : "\(ext) archive"
        case .font: return "Font"
        case .file: return ext.isEmpty ? "File" : "\(ext) file"
        }
    }

    /// "Maya", "Maya and Arjun", "Maya, Arjun and Lea".
    public static func listed(_ names: [String]) -> String {
        if names.count <= 1 { return names.joined() }
        return "\(names.dropLast().joined(separator: ", ")) and \(names.last!)"
    }

    /// "Maya’s", "Luis’s", and "Yours" for the person reading.
    public static func whose(_ name: String) -> String { name == "You" ? "Yours" : "\(name)’s" }

    /* ---------- The places ---------- */

    public static let drive = "Drive"
    public static let sharedWithMe = "Shared with me"
    public static let recentlyDeleted = "Recently deleted"
    /// Rule 7: said in place of asking a route that is not there.
    public static let needsWorker = "Update this workspace's worker to use the Drive."
    public static let loading = "Loading…"
    /// Under the places on the iPhone.
    public static let onlineOnly = "Files stay in the cloud and download when you open them."

    /* ---------- A folder ---------- */

    public static let newFolder = "New folder"
    public static let upload = "Upload"
    public static let refresh = "Refresh"
    public static let viewLabel = "View"
    public static let viewGrid = "Grid"
    public static let viewList = "List"
    public static let columnName = "Name"
    public static let columnVersion = "Version"
    public static let columnSize = "Size"
    public static let columnUpdated = "Updated"
    public static let columnBy = "By"
    public static let emptyTitle = "Nothing here yet"
    /// The Mac's and a browser's say to drop files; the iPhone's points at +.
    public static func emptyLine(_ device: DriveDevice) -> String {
        device == .phone ? "Choose + to add photos or files." : "Drop files anywhere in this window, or choose Upload."
    }
    public static let folderKind = "Folder"
    public static let sharedMark = "Shared"
    public static let unseenMark = "New version you haven’t opened"
    public static let loadingMore = "Loading more…"
    public static let showMore = "Show more"

    /// Under a tile's name: "v5 · 24 KB".
    public static func fileMeta(_ version: Int, _ size: Int) -> String { "v\(version) · \(sizeWords(size))" }
    /// A list row's Version: "v5".
    public static func versionMark(_ version: Int) -> String { "v\(version)" }
    /// Under a shared folder's name: "Shared with 2".
    public static func sharedWith(_ people: Int) -> String { "Shared with \(people)" }
    /// A tile whose file is on its way: "Uploading · 62%".
    public static func uploadingMeta(_ fraction: Double) -> String { "Uploading · \(Int((fraction * 100).rounded()))%" }
    public static func itemsWords(_ n: Int) -> String { plural(n, "item") }

    /* The iPhone's +. */

    /// "Add to Brand".
    public static func addTo(_ folder: String) -> String { "Add to \(folder)" }
    public static let photoLibrary = "Photo Library"
    public static let filesApp = "Files"
    public static let newVersion = "New version"
    /// The + itself, and the button that changes the view, as VoiceOver
    /// says them.
    public static let add = "Add"
    public static let showAsList = "Show as a list"
    public static let showAsGrid = "Show as a grid"
    /// The iPhone's Move to is a list of places and their folders: the
    /// button that moves it to the one shown.
    public static let moveHere = "Move here"
    public static let done = "Done"

    /* ---------- The panel, and the viewer's Details ---------- */

    public static let open = "Open"
    public static let share = "Share…"
    public static let delete = "Delete"
    public static let rename = "Rename"
    public static let download = "Download"
    public static let moveTo = "Move to"
    public static let versions = "Versions"
    public static let current = "Current"
    public static let makeCurrent = "Make current"
    public static let view = "View"
    public static let downloadVersion = "Download this version"
    public static let whereLabel = "Where"
    public static let access = "Access"
    public static let sha256 = "SHA-256"
    public static let shaCopy = "Copy the whole SHA-256"
    public static let copied = "Copied"
    public static let detailsLabel = "File details"
    public static let moreVersions = "Show older versions"
    public static func selectedWords(_ n: Int) -> String { "\(n) selected" }

    /// "SVG image · 24 KB".
    public static func kindLine(_ kind: DriveKind, _ type: String, _ size: Int) -> String { "\(kindWords(kind, type)) · \(sizeWords(size))" }

    /// The dot's sentence. `who` is a name, never "You".
    public static func unseenLine(_ who: String, _ version: Int, _ at: Int, now: Int = Clock.now) -> String {
        "\(who) uploaded version \(version) \(timeWords(at, now: now)). You haven’t opened it."
    }

    /// A version's row: "Maya · 12 min ago".
    public static func versionLine(_ who: String, _ at: Int, now: Int = Clock.now) -> String { "\(who) · \(whenWords(at, now: now))" }
    public static func versionFrom(_ madeFrom: Int) -> String { "from version \(madeFrom)" }
    public static func versionLabel(_ version: Int) -> String { "Version \(version)" }

    /// A SHA-256 as the panel shows it: "9f2c…41ab".
    public static func shaShort(_ sha: String) -> String { sha.count > 10 ? "\(sha.prefix(4))…\(sha.suffix(4))" : sha }

    /// Who can open what is in a section.
    public static func accessEveryone(_ workspace: String) -> String { "Everyone in \(workspace)" }
    public static let accessOnlyYou = "Only you"
    public static func accessPeople(_ others: [String]) -> String { others.isEmpty ? accessOnlyYou : "You and \(listed(others))" }
    /// The iPhone's places list, under a private library: "4 people".
    public static func peopleCount(_ n: Int) -> String { plural(n, "person", "people") }

    /* ---------- The questions (*Replacing a file*) ---------- */

    public static let cancel = "Cancel"
    public static let ok = "OK"
    public static let keepBoth = "Keep both"
    public static let replace = "Replace"
    public static let skipThese = "Skip these"

    public static func existsTitle(_ name: String) -> String { "A file named \(name) is already here." }
    public static let existsBody = "Replacing adds yours as its newest version. Every version is kept."
    public static func severalTitle(_ taken: Int, _ all: Int) -> String { "\(taken) of these \(all) files are already here." }
    public static func severalBody(_ names: [String], _ others: Int) -> String {
        "\(listed(names)).\(others > 0 ? " The other \(others == 1 ? "one is" : "\(others) are") uploading." : "")"
    }
    public static func doForAll(_ n: Int) -> String { "Do this for all \(n)" }

    public static func deletedTitle(_ who: String, _ name: String, _ at: Int, now: Int = Clock.now) -> String {
        "\(who) deleted \(name) \(timeWords(at, now: now))."
    }
    public static let deletedBody = "Your upload can bring it back, with yours as its newest version."
    public static let restoreWithYours = "Restore it with your version"

    public static func unseenTitle(_ who: String, _ name: String) -> String { "\(who) uploaded a newer \(name)" }
    public static func unseenBody(_ version: Int, _ at: Int, now: Int = Clock.now) -> String {
        "Version \(version), \(timeWords(at, now: now)). You haven’t opened it."
    }
    /// "Maya’s, version 5".
    public static func theirsLabel(_ who: String, _ version: Int) -> String { "\(whose(who)), version \(version)" }
    public static let yours = "Yours"
    public static func theirsMeta(_ size: Int, _ at: Int, now: Int = Clock.now) -> String { "\(sizeWords(size)) · \(timeWords(at, now: now))" }
    /// "26 KB · from your iPhone".
    public static func yoursMeta(_ size: Int, _ device: String) -> String {
        "\(sizeWords(size)) · from \(device == "browser" ? "this browser" : "your \(device)")"
    }
    public static let makeYoursNewest = "Make yours the newest"
    public static func unseenFooter(_ who: String) -> String { "\(whose(who)) version stays in the file’s history either way." }

    public static func tooLargeTitle(_ name: String) -> String { "\(name) is too large" }
    public static let fullTitle = "The Drive is full"
    public static let showDeleted = "Show Recently deleted"
    public static func sharedTitle(_ folder: String) -> String { "\(folder) holds something shared" }
    public static let sharedBody = "Stop sharing it or move it out first."

    /* ---------- Names ---------- */

    public static let newFolderTitle = "New folder"
    public static let newFolderName = "Untitled folder"
    public static let create = "Create"
    public static func renameTitle(_ name: String) -> String { "Rename \(name)" }
    public static let nameLabel = "Name"

    /* ---------- Moving to another section ---------- */

    public static func moveTitle(_ what: String, _ to: String) -> String { "Move \(what) to \(to)?" }
    public static func moveButton(_ to: String) -> String { "Move to \(to)" }
    public static func moveToEveryone(_ workspace: String, _ what: String) -> String { "Everyone in \(workspace) will see \(what)." }
    public static func moveToOnlyYou(_ what: String) -> String { "Only you will see \(what)." }
    public static func moveToPeople(_ others: [String], _ place: String, _ what: String) -> String {
        if others.isEmpty { return moveToOnlyYou(what) }
        if others.count <= 3 { return "You and \(listed(others)) will see \(what)." }
        return "The \(others.count + 1) people in \(place) will see \(what)."
    }
    public static func todayEveryone(_ workspace: String) -> String { "Today everyone in \(workspace) can." }
    public static let todayOnlyYou = "Today only you can."
    public static func todayPeople(_ others: [String], _ place: String) -> String {
        if others.isEmpty { return todayOnlyYou }
        if others.count <= 3 { return "Today only you and \(listed(others)) can." }
        return "Today only the \(others.count + 1) people in \(place) can."
    }

    /* ---------- Uploads ---------- */

    public static func uploadingCount(_ nth: Int, _ of: Int) -> String { "Uploading \(nth) of \(of)" }
    /// The iPhone's one line above the tabs: "Uploading intro.mov".
    public static func uploadingName(_ name: String) -> String { "Uploading \(name)" }
    public static let uploadsPaused = "Uploads paused"
    public static let uploadsStopped = "Uploads need you"
    public static let hideUploads = "Hide uploads"
    public static let showUploads = "Show uploads"
    public static let pause = "Pause"
    public static let resume = "Resume"
    public static let cancelUpload = "Cancel upload"
    public static let tryAgain = "Try again"
    public static let answer = "Answer"
    public static let waiting = "Waiting"
    public static let paused = "Paused"
    public static let needsAnswer = "Waiting for your answer"
    public static let stalledOffline = "Waiting for the connection."
    public static let stalledBulk = "Waiting until 00:00 UTC: today’s requests are used up."

    /// "45 s left", "2 min left", "1 h 20 min left".
    public static func leftWords(_ secs: Double) -> String {
        if secs < 60 { return "\(max(1, Int(secs.rounded()))) s left" }
        let mins = Int((secs / 60).rounded())
        if mins < 60 { return "\(mins) min left" }
        let hours = mins / 60
        let rest = mins % 60
        return rest == 0 ? "\(hours) h left" : "\(hours) h \(rest) min left"
    }

    /// "870 MB of 1.4 GB · 2 min left"; without a rate yet, "870 MB of 1.4 GB".
    public static func progressLine(_ sent: Int, _ size: Int, _ secsLeft: Double?) -> String {
        "\(sizeWords(sent)) of \(sizeWords(size))\(secsLeft.map { " · \(leftWords($0))" } ?? "")"
    }

    /// The uploads' last line. The iPhone's go on while Doklin is open, and
    /// pick up where they stopped when it opens again.
    public static func uploadsFooter(_ waiting: Int, _ device: DriveDevice) -> String {
        let first = waiting > 0 ? "\(waiting) waiting. " : ""
        switch device {
        case .browser: return "\(first)Keep this tab open until they finish: uploads stop when it closes."
        case .mac: return "\(first)Uploads carry on if you close this window, and pick up where they stopped."
        case .phone: return "\(first)Uploads go on while Doklin is open, and pick up where they stopped."
        }
    }

    /* ---------- Notes ---------- */

    public static let showVersions = "Show versions"
    public static let undo = "Undo"
    public static let dismiss = "Dismiss"
    public static func noteSameVersion(_ name: String) -> String { "\(name) is already this version." }
    public static func noteUpdated(_ name: String, _ version: Int, movedTo: String? = nil) -> String {
        "\(name) updated to version \(version)\(movedTo.map { ", in \($0)." } ?? "")"
    }
    public static func noteKeptBoth(_ name: String) -> String { "Saved as \(name)." }
    public static func noteDeleted(_ name: String) -> String { "\(name) moved to Recently deleted." }
    public static func noteDeletedSeveral(_ n: Int) -> String { "\(itemsWords(n)) moved to Recently deleted." }
    public static func noteRestored(_ name: String, _ place: String) -> String { "\(name) restored to \(place)." }
    public static func noteRestoredRest(_ name: String, _ folder: String) -> String {
        "Restored \(name). The rest of \(folder) stays in Recently deleted."
    }
    public static func noteShared(_ name: String, _ people: [String]) -> String { "Shared \(name) with \(listed(people))." }

    /* ---------- Recently deleted ---------- */

    public static let deletedHead =
        "Deleted files stay here for \(DeletedShare.keptDays) days and still count toward the Drive’s limit. A folder comes back with everything it took."
    public static let deletedEmpty = "Nothing was deleted lately."
    public static let restore = "Restore"
    public static func deletedBy(_ who: String, _ at: Int, now: Int = Clock.now) -> String { "\(who), \(timeWords(at, now: now))" }
    public static func daysLeft(_ deletedAt: Int, now: Int = Clock.now) -> Int {
        max(0, Int((Double(deletedAt + DeletedShare.keptDays * 86_400_000 - now) / 86_400_000).rounded(.up)))
    }
    public static func daysLeftWords(_ days: Int) -> String { "\(plural(days, "day")) left" }
    public static let daysLeftWarn = 3

    /* ---------- Shared with me, and sharing ---------- */

    public static let sharedHead = "Folders and files other people shared with you. They stay where their owner keeps them."
    public static func sharedBy(_ who: String) -> String { "\(who) shared it" }
    public static func shareTitle(_ name: String) -> String { "Share \(name)" }
    public static let shareHint =
        "It stays where it is. The people you pick find it under Shared with me in their Drive, and can open it, add versions and share it with others."
    public static let shareWith = "Share with"
    public static func shareNobody(_ workspace: String) -> String {
        "Nobody else is in \(workspace) yet. Invite somebody from People, then share this with them."
    }
    public static let shareEveryoneOn = "Everyone who could be picked can open it already."
    public static let shareOwnerYou = "you · owner"
    public static let shareOwner = "owner"
    public static let shareYou = "you"
    public static let shareNew = "new"
    public static let shareButton = "Share"
    public static let sharing = "Sharing…"
    public static let stopSharing = "Stop sharing"
    public static func stopTitle(_ name: String, _ who: String) -> String { "Stop sharing \(name) with \(who)?" }
    public static let stopBody = "It leaves their Shared with me. Versions they uploaded stay in each file’s history."

    /* ---------- The viewer ---------- */

    public static func backTo(_ folder: String) -> String { "Back to \(folder)" }
    /// "1 of 8".
    public static func positionWords(_ nth: Int, _ of: Int) -> String { "\(nth) of \(of)" }
    /// The iPhone's bar, under the name: "Version 5 · 1 of 6".
    public static func phoneSubtitle(_ version: Int, _ nth: Int, _ of: Int) -> String {
        "\(versionLabel(version)) · \(positionWords(nth, of))"
    }
    public static let details = "Details"
    public static let comments = "Comments"
    public static let previousFile = "Previous file"
    public static let nextFile = "Next file"

    static let units: [String: Double] = ["GB": 1e9, "MB": 1e6, "KB": 1e3]

    /// "12 of 48 MB": both in the whole's unit, said once.
    static func partOf(_ done: Int, _ total: Int) -> String {
        let whole = sizeWords(total)
        let unit = whole.split(separator: " ").last.map(String.init) ?? ""
        let per = units[unit] ?? 1
        let part = Double(min(done, total)) / per
        let said = part >= 10 || per == 1 ? String(Int(part.rounded())) : UsageWords.tenth(part)
        return "\(said) of \(whole)"
    }

    /// "Loading 12 of 48 MB".
    public static func loadingWords(_ done: Int, _ total: Int?) -> String {
        guard let total, total > 0 else { return done > 0 ? "Loading \(sizeWords(done))" : "Loading…" }
        return "Loading \(partOf(done, total))"
    }
    public static func couldntShow(_ name: String) -> String { "Doklin couldn’t show \(name)." }

    public static func olderNote(_ version: Int, _ who: String?) -> String {
        "You’re looking at version \(version)\(who.map { ", from \($0)" } ?? "")."
    }
    public static func backToVersion(_ version: Int) -> String { "Back to version \(version)" }
    public static func noteMadeCurrent(_ name: String, _ version: Int, _ from: Int) -> String {
        "\(name) updated to version \(version), a copy of version \(from)."
    }

    public static func noteDownloading(_ name: String) -> String { "Downloading \(name)…" }
    public static func noteDownloaded(_ name: String) -> String { "\(name) downloaded." }
    /// The iPhone's Open in…, and saving to Files.
    public static let openIn = "Open in…"
    public static let saveToFiles = "Save to Files"

    /* The iPhone's viewer alone: its bars and its Details sheet. */

    /// What the share button is for, read aloud.
    public static let shareFile = "Open in another app, or save to Files"
    /// The name in the bar, read aloud: it opens Details.
    public static func titleLabel(_ name: String, _ version: Int) -> String { "\(name), version \(version). Show details" }
    public static let backdrop = "Backdrop"
    /// Details' first line: "SVG image · 24 KB · 512 × 512 · Library / Brand".
    public static func detailsLine(_ kind: DriveKind, _ type: String, _ size: Int, pixels: (w: Double, h: Double)?, place: String?) -> String {
        ([kindLine(kind, type, size)] + (pixels.map { [pixelsWords($0.w, $0.h)] } ?? []) + (place.map { [$0] } ?? []))
            .joined(separator: " · ")
    }
    /// Under a version's maker: "12 min ago · 24 KB", "Yesterday · 22 KB · from version 3".
    public static func versionMeta(_ at: Int, _ size: Int, madeFrom: Int? = nil, now: Int = Clock.now) -> String {
        "\(whenWords(at, now: now)) · \(sizeWords(size))\(madeFrom.map { " · \(versionFrom($0))" } ?? "")"
    }

    /* Pictures. */

    public static let fit = "Fit"
    public static let actualSize = "Actual size"
    public static func zoomWords(_ scale: Double) -> String { "\(Int((scale * 100).rounded()))%" }
    public static func pixelsWords(_ w: Double, _ h: Double) -> String { "\(Int(w.rounded())) × \(Int(h.rounded()))" }
    public static let backdropChecks = "Checks"
    public static let backdropLight = "Light"
    public static let backdropDark = "Dark"
    public static func backdropWords(_ name: String) -> String { "Backdrop: \(name)" }
    public static func previewNote(_ name: String) -> String { "This is a preview. Download \(name) for the full picture." }

    /* A PDF. */

    public static func pageOf(_ page: Int, _ of: Int) -> String { "Page \(page) of \(of)" }

    /* A video. */

    /// "0:07", "1:02:45".
    public static func clockWords(_ secs: Double) -> String {
        let s = max(0, Int(secs.isFinite ? secs : 0))
        let two = { (n: Int) in n < 10 ? "0\(n)" : "\(n)" }
        let h = s / 3600
        let m = (s % 3600) / 60
        return h > 0 ? "\(h):\(two(m)):\(two(s % 60))" : "\(m):\(two(s % 60))"
    }

    /* What the viewer cannot show. */

    /// A kind of file as many of it: "Figma files", "MKV videos".
    public static func kindsWords(_ kind: DriveKind, _ type: String) -> String {
        let one = kindWords(kind, type)
        let fileish = ["file", "image", "archive", "document"].contains { one.lowercased().hasSuffix($0) }
        if type.isEmpty { return one == "File" ? "this kind of file" : "\(one.lowercased())\(fileish ? "s" : " files")" }
        if [" file", " image", " archive", " document"].contains(where: { one.hasSuffix($0) }) { return "\(one)s" }
        let ext = type.uppercased()
        switch one {
        case "Video": return "\(ext) videos"
        case "Audio": return "\(ext) audio files"
        case "Spreadsheet": return "\(ext) spreadsheets"
        case "Presentation": return "\(ext) presentations"
        case "Font": return "\(ext) fonts"
        default: return "\(one) files"
        }
    }

    static func orDownload(_ device: DriveDevice, web: String) -> String {
        switch device {
        case .mac: return "Open it in its app, or download it."
        case .browser: return web
        case .phone: return "Open it in another app, or save it to Files."
        }
    }

    /// "Doklin can’t show Figma files. Open it in another app, or save it to Files."
    public static func cantShow(_ kind: DriveKind, _ type: String, _ device: DriveDevice) -> String {
        "Doklin can’t show \(kindsWords(kind, type)). \(orDownload(device, web: "Download it to open it."))"
    }
    /// A video the player refused, or (`sound`) an audio file.
    public static func cantPlay(_ name: String, _ device: DriveDevice, deviceName: String = "iPhone", sound: Bool = false) -> String {
        let here = switch device {
        case .mac: "Mac"
        case .browser: "browser"
        case .phone: deviceName
        }
        return "This \(here) can’t play \(name). \(orDownload(device, web: sound ? "Download it to listen to it." : "Download it to watch it."))"
    }
    public static func cantUnlock(_ name: String, _ device: DriveDevice) -> String {
        "\(name) is locked with a password, so Doklin can’t show it. \(orDownload(device, web: "Download it to open it."))"
    }
    public static func cantRead(_ name: String, _ device: DriveDevice) -> String {
        "Doklin can’t read \(name). It may be damaged. \(orDownload(device, web: "Download it to open it."))"
    }
    public static func cantPreview(_ name: String, _ device: DriveDevice) -> String {
        "There is no preview of \(name) yet. \(orDownload(device, web: "Download it to open it."))"
    }

    /* ---------- Links (*Links*) ---------- */

    public static let copyLink = "Copy link"
    public static let noteLinkCopied = "Link copied. Paste it into a note."
    /// What an agent's `doklin drive` takes: "drive:Library/Brand/logo.svg".
    public static let copyPath = "Copy path"
    /// The path whole, as it was copied.
    public static func notePathCopied(_ path: String) -> String { "Path copied: \(path)" }
    /// Beside the path itself, in Details.
    public static let path = "Path"
    /// A version's own link, in Details: "Copy a link to version 4".
    public static func copyVersionLink(_ version: Int) -> String { "Copy a link to version \(version)" }
    public static let usedIn = "Used in"
    public static let usedInNone = "No document links to this file."
    /// Under the documents listed, when there are more than the answer names.
    public static let usedInMore = "More documents link to it than are listed here."
    /// "4 documents", "1 document"; with more than were counted, "more than 20 documents".
    public static func documentsWords(_ n: Int, more: Bool = false) -> String {
        more ? "more than \(plural(n, "document"))" : plural(n, "document")
    }

    /// Before a replace of a file documents use.
    public static func usedReplaceTitle(_ name: String, _ n: Int, more: Bool = false) -> String {
        "\(name) is used in \(documentsWords(n, more: more))."
    }
    public static let usedReplaceBody = "They will show your version from now on. Links pinned to a version keep theirs."
    public static let showDocuments = "Show the documents"
    /// Before a delete of a file documents use.
    public static func usedDeleteTitle(_ name: String) -> String { "Delete \(name)?" }
    public static func usedDeleteWarning(_ name: String, _ n: Int, more: Bool = false) -> String {
        "\(name) is used in \(documentsWords(n, more: more)). Their links will say it was deleted."
    }
    public static let usedDeleteBody = "It stays in Recently deleted for \(DeletedShare.keptDays) days."

    /// A pinned link's chip, after the file's name: "v1".
    public static func pinnedMark(_ version: Int) -> String { versionMark(version) }
    /// A link's card: "Version 5 · Library / Brand".
    public static func linkCardLine(_ version: Int, _ place: String) -> String { "\(versionLabel(version)) · \(place)" }
    public static let showInDrive = "Show in Drive"
    public static let newerExists = "A newer version exists."
    /// A link whose file is not there for this person: deleted for good, in
    /// a section they cannot open, or never there. One answer for all three.
    public static let linkCantOpen = "This file can’t be opened. It was deleted, or it isn’t shared with you."
    /// A link whose file is in Recently deleted: "logo.svg was deleted",
    /// under it who and when, with Restore.
    public static func linkDeletedTitle(_ name: String) -> String { "\(name) was deleted" }
    public static func linkDeletedBody(_ who: String?, _ at: Int, now: Int = Clock.now) -> String {
        "\(who.map { "\($0) deleted it" } ?? "It was deleted") \(timeWords(at, now: now)). It is in Recently deleted."
    }
    /// A pinned link whose version is not in the file's history.
    public static func linkNoVersion(_ name: String, _ version: Int) -> String { "\(name) has no version \(version)." }

    /* ---------- Files in notes (*Files in notes*) ---------- */

    /// The switch between a link and a block.
    public static let embedShowAs = "Show as"
    public static let embedLink = "Link"
    public static let embedPreview = "Preview"
    /// The block of a file with no preview.
    public static let embedCard = "Card"
    public static let openInViewer = "Open in viewer"
    /// A block's line: "v5 · Library / Brand".
    public static func embedPlaceLine(_ version: Int, _ place: String) -> String {
        place.isEmpty ? versionMark(version) : "\(versionMark(version)) · \(place)"
    }
    /// A block whose newest version the reader has not opened: "Maya
    /// uploaded version 6". `who` is a name, never "You".
    public static func embedUploaded(_ who: String, _ version: Int) -> String { "\(who) uploaded version \(version)" }
    /// A pinned block whose file has moved on.
    public static func embedPinnedNewer(_ version: Int) -> String { "\(versionMark(version)) · \(newerExists)" }

    /// When a file card says its file was last changed, after a comma:
    /// "just now", "12 min ago", "2 h ago", "yesterday", "Monday", "3 Dec".
    public static func cardWhen(_ ms: Int, now: Int = Clock.now, calendar: Calendar = .current) -> String {
        let said = whenWords(ms, now: now, calendar: calendar)
        if said == "Just now" { return "just now" }
        if said == "Today" { return "\(max(1, Int((Double(now - ms) / 3_600_000).rounded()))) h ago" }
        return said == "Yesterday" ? "yesterday" : said
    }
    /// A file card's line: "Figma file · 24 MB · v5 · Maya, 2 h ago".
    public static func cardLine(
        _ kind: DriveKind, _ type: String, _ size: Int, _ version: Int, _ who: String, _ at: Int,
        now: Int = Clock.now, calendar: Calendar = .current
    ) -> String {
        "\(kindLine(kind, type, size)) · \(versionMark(version)) · \(who), \(cardWhen(at, now: now, calendar: calendar))"
    }
    /// A block whose file could not be read, with nothing of it kept.
    public static let offline = "Offline"
    /// A block whose file is in Recently deleted, beside Restore.
    public static func embedDeleted(_ who: String, _ at: Int, now: Int = Clock.now) -> String {
        "\(who) deleted this file \(timeWords(at, now: now))"
    }
    public static func downloadName(_ name: String) -> String { "Download \(name)" }
    public static func playName(_ name: String) -> String { "Play \(name)" }
    public static func playOrPauseName(_ name: String) -> String { "Play or pause \(name)" }
    /// A PDF block's page, for VoiceOver: "Page 3 of brand.pdf".
    public static func pageOfName(_ page: Int, _ name: String) -> String { "Page \(page) of \(name)" }
    /// A PDF block's ‹ and ›, and an audio line's bar, for VoiceOver.
    public static let previousPage = "Previous page"
    public static let nextPage = "Next page"
    public static let position = "Position"

    /// A file put into a note while it uploads: "Uploading 12 of 48 MB".
    public static func uploadingWords(_ sent: Int, _ size: Int) -> String {
        size > 0 ? "Uploading \(partOf(sent, size))" : "Uploading…"
    }
    public static func pausedWords(_ sent: Int, _ size: Int) -> String {
        size > 0 ? "Paused at \(partOf(sent, size))" : paused
    }
    public static let waitingToUpload = "Waiting to upload"
    /// A note with no Drive to put a file in.
    public static let noteHasNoDrive = "A file can’t be uploaded from this note: where it is has no Drive."

    /// The picker.
    public static let pickerTitle = "Image, video or file"
    public static let pickerRecent = "Recent"
    public static let pickerBrowse = "Browse"
    /// The picker's search box, and what it says when nothing matches.
    public static let pickerSearch = "Search the Drive"
    public static let pickerNoMatch = "No file matches."
    public static let insertAsLink = "Insert as link"
    public static let pickerEmpty = "Nothing here yet."
    public static let pickerNoDrive = "This workspace has no Drive yet."
    public static let uploadAFile = "Upload a file"
    public static let uploadHint = "A picture, a video, a PDF or any other file. Each one becomes a block in the note."
    public static let uploadsTo = "Uploads to"
    public static let uploadsToNote = "The Drive folder that matches this note’s folder."
    public static let change = "Change"
    public static let uploadTo = "Upload to"
    public static let thisNotesFolder = "This note’s folder"

    /* The iPhone's own: the + above the keyboard, and the Drive's picker
       as a sheet. */

    /// The + itself, as VoiceOver says it, and its menu.
    public static let addToNote = "Add a picture or a file"
    public static let notePhotos = "Photos"
    public static let noteCamera = "Camera"
    /// Under Drive in the menu.
    public static let noteDriveHint = "A file that is already there"
    /// The sheet's switch: what a tap on a file writes.
    public static let addAs = "Add as"
    public static let asBlock = "As a block"
    public static let asLink = "As a link"
    public static let pickerFolders = "Folders"
    public static let pickerFiles = "Files"
    public static let pickerFolderEmpty = "This folder is empty."
    public static let noCamera = "This device has no camera Doklin can use."
    /// What a photo taken for a note is called: "Photo 2026-03-14 09.41.07.jpg".
    public static func cameraName(_ taken: Date, video: Bool, calendar: Calendar = .current) -> String {
        let c = calendar.dateComponents([.year, .month, .day, .hour, .minute, .second], from: taken)
        let two = { (n: Int?) -> String in (n ?? 0) < 10 ? "0\(n ?? 0)" : "\(n ?? 0)" }
        let stamp = "\(c.year ?? 0)-\(two(c.month))-\(two(c.day)) \(two(c.hour)).\(two(c.minute)).\(two(c.second))"
        return video ? "Video \(stamp).mov" : "Photo \(stamp).jpg"
    }
    /// A file put into a note that could not be handed to it.
    public static let noteCantAdd = "Doklin couldn’t add that to the note. Try again."

    /* ---------- Comments (*Comments*) ---------- */

    /// The composer, fixed at the sheet's bottom.
    public static let commentPlaceholder = "Comment, or @ to mention"
    /// A thread begun on an older version than the file's current one: "on version 4".
    public static func onVersion(_ version: Int) -> String { "on version \(version)" }
    /// Above the list, the threads resolved and left out of it: "1 resolved", "3 resolved".
    public static func resolvedCount(_ n: Int) -> String { "\(n) resolved" }
    public static let showResolved = "Show resolved"
    public static let hideResolved = "Hide resolved"
    public static let reply = "Reply"
    public static let resolve = "Resolve"
    public static let reopen = "Reopen"
    public static let deleteThread = "Delete thread"
    /// Before a thread is deleted.
    public static let deleteThreadTitle = "Delete this thread?"
    public static let deleteThreadBody = "It and its replies are removed for everyone who can open the file."
    public static let noComments = "No comments yet."
    /// The sheet while its threads are read.
    public static let commentsReading = "Reading comments…"

    /* ---------- Tags, descriptions and search ----------
       What the Drive says of a file's description and tags, of the filters
       of a folder and of the workspace's search (docs/drive.md, *Tags,
       descriptions and search*, *What the apps show*). A tag's chips, menus
       and sheets say the documents' own words (TagsRow.swift,
       TagSheets.swift); these are the Drive's.

       CHANGE BOTH: every word of this block is the Mac's and a browser's
       too (src/driveWords.ts), down to the line that ends it.
       `searchOffline` is the engine's as well (`SEARCH_OFFLINE`,
       engine/src/cloud/drive.rs): change all three. */

    /// A count as these words write it: "1,000".
    static func count(_ n: Int) -> String { LimitWords.count(n, locale: Locale(identifier: "en_US")) }

    /* A file's description. The longest one is the worker's
       (`DRIVE_DESC_MAX`, cloud-worker/src/limits.ts): the iPhone never
       holds the number, and reads it from the refusal that says it
       (`DriveRefused.most`). */

    public static let addDescription = "Add a description"
    public static let editDescription = "Edit the description"
    /// Over the box a description is written in.
    public static let descriptionLabel = "What this file is, for people, agents and search"
    public static let save = "Save"
    /// Under the box: "86 of 1,000".
    public static func descriptionCount(_ chars: Int, most: Int) -> String { "\(count(chars)) of \(count(most))" }

    /* A file's tags, and its Info. */

    public static let tags = "Tags"
    public static let created = "Created"
    public static let edited = "Edited"
    /// Under Created's time: "by you", "by Maya".
    public static func factBy(_ who: String) -> String { "by \(who == "You" ? "you" : who)" }
    /// Under Edited's: "by Maya · version 5".
    public static func factByVersion(_ who: String, _ version: Int) -> String { "\(factBy(who)) · version \(version)" }
    /// Somebody put in a person tag of a file: "Maya Chen is told once."
    public static func toldOnce(_ names: [String]) -> String { "\(listed(names)) \(names.count == 1 ? "is" : "are") told once." }
    /// In a person tag's menu, beside somebody who cannot open the file.
    public static let cantOpenFileHint = "can't open this file"

    /* The filter bar. */

    public static let filterLabel = "Filter files"
    /// The box's hint, and what it is called: "Filter Brand".
    public static func filterHint(_ folder: String) -> String { "Filter \(folder)" }
    public static let filterType = "Type"
    public static let filterTag = "Tag"
    public static let filterPerson = "Person"
    public static let filterEdited = "Edited"
    public static let anyType = "Any type"
    public static let anyTags = "Any tags"
    public static let anyValue = "Any value"
    public static let anyDay = "Any day"
    public static let anyone = "Anyone"
    public static let anyTime = "Any time"
    public static let filterMe = "Me"
    public static let lastEditedBy = "Last edited by"
    public static let lastEdited = "Last edited"
    public static let filterAgents = "Agents"
    /// A date tag's two spans.
    public static let dayTodayOrBefore = "Today or before"
    public static let dayNext7 = "Next 7 days"
    /// When a file was last edited, as the Edited chip offers it.
    public static let editedToday = "Today"
    public static let editedWeek = "Last 7 days"
    public static let editedMonth = "Last 30 days"
    /// A kind of file as the Type chip lists it.
    public static func kindName(_ kind: DriveKind) -> String {
        switch kind {
        case .image: "Images"
        case .vector: "Vector images"
        case .pdf: "PDFs"
        case .video: "Videos"
        case .audio: "Audio"
        case .design: "Design files"
        case .text: "Text files"
        case .sheet: "Spreadsheets"
        case .slides: "Presentations"
        case .archive: "Archives"
        case .font: "Fonts"
        case .file: "Other files"
        }
    }
    /// A chip that filters: "Type: Images", "Status: Final", "Status: any",
    /// "Edited by Maya", "Edited by me", "Edited: last 7 days".
    public static func typeChip(_ kind: String) -> String { "\(filterType): \(kind)" }
    public static func tagChip(_ name: String, _ value: String?) -> String { "\(name): \(value ?? "any")" }
    public static func personChip(_ who: String) -> String { "Edited by \(who == filterMe ? "me" : who)" }
    public static func editedChip(_ span: String) -> String { "\(filterEdited): \(span.lowercased())" }
    /// A chip's ×: "Clear Type".
    public static func clearFilter(_ name: String) -> String { "Clear \(name)" }
    /// "3 files", "1 file"; with more past the page, "100 files and 12 more".
    public static func foundCount(_ n: Int, more: Int = 0) -> String {
        more > 0 ? "\(filesWords(n)) and \(count(more)) more" : filesWords(n)
    }
    public static let scopeLabel = "Where to look"
    /// The folder's own half of the switch: "Brand and its folders", and at a
    /// section's top "All of Library".
    public static func scopeHere(_ name: String, top: Bool) -> String { top ? "All of \(name)" : "\(name) and its folders" }
    public static let wholeDrive = "The whole Drive"
    public static let clearFilters = "Clear filters"
    public static let noMatch = "No file here matches."
    /// Under it: where nothing was found. `folder` nil: the whole Drive.
    public static func noMatchLine(_ folder: String?) -> String {
        folder.map { "Nothing in \($0) or its folders has all of these." } ?? "Nothing in the Drive has all of these."
    }
    public static let lookWholeDrive = "Look in the whole Drive"
    /// A found file's menu: its folder, with it selected.
    public static let showInFolder = "Show in its folder"

    /* The workspace's search. */

    public static let searchBack = "Search"
    /// Over the box.
    public static let searchHint = "Documents and Drive files, by name, words or a tag"
    public static let searchWhat = "What to search"
    public static let searchAll = "All"
    public static let searchDocuments = "Documents"
    public static let searchDrive = "Drive"
    /// "3 documents and 2 Drive files".
    public static func searchSummary(_ documents: Int, _ files: Int) -> String {
        "\(plural(documents, "document")) and \(count(files)) Drive \(files == 1 ? "file" : "files")"
    }
    /// A found file's place: "Library / Brand · v5 · 24 KB".
    public static func foundPlace(_ place: String, _ version: Int, _ size: Int) -> String { "\(place) · \(fileMeta(version, size))" }
    /// And who edited it last: "Edited 12 min ago by Maya", "… by you".
    public static func foundEdited(_ when: String, _ who: String) -> String { "\(edited) \(when) \(factBy(who))" }
    /// Under the Drive's group, past its page: "12 more Drive files match; a longer search narrows it".
    public static func foundMore(_ more: Int) -> String {
        "\(count(more)) more Drive \(more == 1 ? "file matches" : "files match"); a longer search narrows it"
    }
    /// Under the results.
    public static let searchDriveNote =
        "A Drive file is found by its name, its description and its tags. Words inside a file are not read."
    /// Where the domain cannot be reached: documents are searched on the device.
    public static let searchOffline = "Drive files can't be searched offline."

    /* The end of the block the Mac says too. */

    /// "1,204 files", "1 file" (`filesWords`, src/driveWords.ts: change both).
    public static func filesWords(_ n: Int) -> String { "\(count(n)) file\(n == 1 ? "" : "s")" }

    /* The iPhone's own: its Details sheet, its search box, its
       chips and their sheets, its Search tab. */

    /// Over a file's description, in Details.
    public static let descriptionTitle = "Description"
    /// A folder's search box: "Search Brand".
    public static func searchIn(_ folder: String) -> String { "Search \(folder)" }
    /// The first chip: "In Brand".
    public static func chipIn(_ folder: String) -> String { "In \(folder)" }
    /// Above what was found: "3 files in Brand and its folders", "3 files
    /// in all of Library", "3 files in the whole Drive".
    public static func countLine(_ n: Int, whole: Bool, folder: String, top: Bool) -> String {
        "\(filesWords(n)) in \(whole ? "the whole Drive" : top ? "all of \(folder)" : scopeHere(folder, top: false))"
    }
    /// The button beside it; read aloud, `clearFilters`.
    public static let clear = "Clear"
    public static let searching = "Searching…"
    /// The Search tab's Drive group, past its first page: "Show 12 more".
    public static func showMoreFiles(_ n: Int) -> String { "Show \(count(n)) more" }
    /// A rename's last line when the Drive could not be told.
    public static func renameLeft(_ why: String) -> String { "Drive files keep the old tag for now. \(why)" }

    /* ---------- Drive storage, in Settings (the superadmin's) ---------- */

    /// The screen's name, the Mac's page's too (`STORAGE_TITLE`, src/driveWords.ts): change both.
    public static let storageTitle = "Drive storage"
    public static let holdsUpTo = "The Drive holds up to"
    public static let largestFile = "The largest file it takes"
    public static let saveLimits = "Save limits"
    public static func usedOf(_ used: Int, _ cap: Int) -> String { "\(sizeWords(used)) of \(sizeWords(cap)) used" }
}
