import DoklinKit
import ImageIO
import SwiftUI
import UIKit

/// The Drive's marks: the symbol a kind of file, a place and a folder are
/// shown by (`KIND_ICON`, `SECTION_ICON`, src/DriveIcons.tsx and
/// src/DriveSidebar.tsx). The kind is the worker's (rule 8); only its
/// picture is chosen here.
enum DriveLook {
    /// A place's `kind`, as the worker says it: Library, a private library
    /// (`team`, with its people) and this person's My files (`private`).
    static let library = "library"
    static let privateLibrary = "team"
    static let myFiles = "private"

    static let folder = "folder"
    static let people = "person.2"
    static let trash = "trash"

    static func symbol(_ kind: DriveKind) -> String {
        switch kind {
        case .image: "photo"
        case .vector: "scribble.variable"
        case .pdf: "doc.text"
        case .video: "film"
        case .audio: "music.note"
        case .design: "paintbrush.pointed"
        case .text: "doc.plaintext"
        case .sheet: "tablecells"
        case .slides: "rectangle.on.rectangle"
        case .archive: "archivebox"
        case .font: "textformat"
        case .file: "doc"
        }
    }

    static func symbol(place kind: String) -> String {
        switch kind {
        case library: "books.vertical"
        case privateLibrary: "lock"
        default: "person"
        }
    }

    /// The places in the Mac sidebar's order: Library, the private
    /// libraries by name, My files.
    static func ordered(_ sections: [DrivePlace]) -> [DrivePlace] {
        let rank = { (kind: String) in kind == library ? 0 : kind == privateLibrary ? 1 : 2 }
        return sections.sorted { a, b in
            rank(a.kind) != rank(b.kind) ? rank(a.kind) < rank(b.kind) : byName(a.name, b.name)
        }
    }

    /// Names in the order a person reads them: "file 2" before "file 10".
    static func byName(_ a: String, _ b: String) -> Bool {
        a.localizedStandardCompare(b) == .orderedAscending
    }

    /// The extension a name ends with, as a tile shows it: "MOV".
    static func ext(of name: String) -> String {
        guard let dot = name.lastIndex(of: "."), dot != name.startIndex else { return "" }
        return name[name.index(after: dot)...].uppercased()
    }
}

/// The small pictures already decoded, by the version they are of: a tile
/// scrolled back into view decodes nothing again.
@MainActor
enum DriveThumbCache {
    private static let cache: NSCache<NSString, UIImage> = {
        let cache = NSCache<NSString, UIImage>()
        cache.countLimit = 600
        return cache
    }()

    static func image(_ file: DriveFile) -> UIImage? {
        image(file.thumb, key: file.sha256.isEmpty ? "\(file.id)#\(file.version)" : file.sha256)
    }

    static func image(_ thumb: DriveThumb, key: String) -> UIImage? {
        if let held = cache.object(forKey: key as NSString) { return held }
        guard let data = thumb.smallData, let image = UIImage(data: data) else { return nil }
        cache.setObject(image, forKey: key as NSString)
        return image
    }

    /// A picture of a file on this iPhone, no larger than `side` points:
    /// the one an upload is sending. Nil for what is no picture.
    nonisolated static func picture(at path: String, side: CGFloat) -> UIImage? {
        let url = URL(fileURLWithPath: path) as CFURL
        guard let source = CGImageSourceCreateWithURL(url, nil) else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: side * 3,
        ]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        return UIImage(cgImage: image)
    }
}

/// A file's picture: its thumbnail, or the icon of its kind with the
/// extension; a video a play mark. Four to three, as the design's tiles.
struct DriveThumbView<Over: View>: View {
    let picture: UIImage?
    let symbol: String
    let ext: String
    var play = false
    var outlined = false
    @ViewBuilder var over: () -> Over

    var body: some View {
        Theme.sunken
            .aspectRatio(4.0 / 3.0, contentMode: .fit)
            .overlay {
                if let picture {
                    Image(uiImage: picture)
                        .resizable()
                        .scaledToFit()
                } else {
                    VStack(spacing: 5) {
                        Image(systemName: symbol)
                            .font(.system(size: 26, weight: .light))
                        if !ext.isEmpty {
                            Text(ext)
                                .font(.system(size: 11, weight: .bold))
                                .kerning(0.4)
                                .lineLimit(1)
                        }
                    }
                    .foregroundStyle(Theme.text2)
                }
            }
            .overlay {
                if play {
                    Image(systemName: "play.fill")
                        .font(.system(size: 13))
                        .foregroundStyle(.white)
                        .frame(width: 34, height: 34)
                        .background(.black.opacity(0.55), in: Circle())
                        .accessibilityHidden(true)
                }
            }
            .overlay(alignment: .bottom) { over() }
            .clipShape(RoundedRectangle(cornerRadius: 8))
            .overlay {
                RoundedRectangle(cornerRadius: 8)
                    .strokeBorder(outlined ? Theme.accent : Theme.border, lineWidth: outlined ? 2 : 1)
            }
    }
}

extension DriveThumbView where Over == EmptyView {
    init(picture: UIImage?, symbol: String, ext: String, play: Bool = false, outlined: Bool = false) {
        self.init(picture: picture, symbol: symbol, ext: ext, play: play, outlined: outlined) { EmptyView() }
    }
}

extension DriveThumbView {
    /// A Drive file's own picture.
    @MainActor
    init(file: DriveFile, @ViewBuilder over: @escaping () -> Over) {
        self.init(
            picture: DriveThumbCache.image(file), symbol: DriveLook.symbol(file.kind), ext: file.extLabel, play: file.kind == .video,
            over: over
        )
    }
}

extension DriveThumbView where Over == EmptyView {
    @MainActor
    init(file: DriveFile) {
        self.init(file: file) { EmptyView() }
    }
}

/// A file's picture at a list row's size.
struct DriveSmallThumb: View {
    let file: DriveFile

    var body: some View {
        Group {
            if let picture = DriveThumbCache.image(file) {
                Image(uiImage: picture)
                    .resizable()
                    .scaledToFill()
            } else {
                Image(systemName: DriveLook.symbol(file.kind))
                    .font(.system(size: 17))
                    .foregroundStyle(Theme.text2)
            }
        }
        .frame(width: 36, height: 36)
        .background(Theme.sunken)
        .clipShape(RoundedRectangle(cornerRadius: 6))
        .overlay {
            RoundedRectangle(cornerRadius: 6).strokeBorder(Theme.border, lineWidth: 1)
        }
        .accessibilityHidden(true)
    }
}

/// A folder's mark at a list row's size.
struct DriveSmallIcon: View {
    let symbol: String

    var body: some View {
        Image(systemName: symbol)
            .font(.system(size: 19))
            .foregroundStyle(Theme.accent)
            .frame(width: 36, height: 36)
            .accessibilityHidden(true)
    }
}

/// How far an upload is: the design's thin bar.
struct DriveBar: View {
    let fraction: Double

    var body: some View {
        GeometryReader { box in
            Capsule()
                .fill(Theme.accent)
                .frame(width: max(0, min(1, fraction)) * box.size.width)
        }
        .frame(height: 4)
        .background(Theme.border, in: Capsule())
        .animation(.linear(duration: 0.3), value: fraction)
        .accessibilityHidden(true)
    }
}

/// The dot before a name: a version its reader has not opened.
struct DriveDot: View {
    var body: some View {
        Circle()
            .fill(Theme.accent)
            .frame(width: 8, height: 8)
            .accessibilityLabel(DriveWords.unseenMark)
    }
}

/// The design's wide buttons under a question: the answer that is the
/// default filled, the others outlined, Cancel bare.
struct DrivePhoneButton: ButtonStyle {
    enum Kind {
        case primary, plain, quiet, danger
    }

    let kind: Kind
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.semibold))
            .lineLimit(1)
            .minimumScaleFactor(0.8)
            .foregroundStyle(ink)
            .frame(maxWidth: .infinity, minHeight: 48)
            .background(kind == .primary ? Theme.accent : Color.clear, in: RoundedRectangle(cornerRadius: 12))
            .overlay {
                if kind == .plain || kind == .danger {
                    RoundedRectangle(cornerRadius: 12).strokeBorder(Theme.border, lineWidth: 1)
                }
            }
            .contentShape(RoundedRectangle(cornerRadius: 12))
            .opacity(configuration.isPressed ? 0.7 : enabled ? 1 : 0.5)
    }

    private var ink: Color {
        switch kind {
        case .primary: .white
        case .plain, .quiet: Theme.text1
        case .danger: Theme.errorInk
        }
    }
}
