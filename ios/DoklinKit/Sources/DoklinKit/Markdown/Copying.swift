// What copying a block of the reader puts on the clipboard: the Mac's rule
// (src/clipboard.ts). A clipboard holds more than one version of what was
// copied, and the app pasted into takes the one it reads.
//
//   - A paragraph or a heading is its words, as words selected inside one
//     block are on the Mac: no `#`, no `**`. What formatting they have is in
//     a formatted version beside them.
//   - A block of code is its code, with no fence.
//   - Any other block (a list, a quote, a callout, a table) is markdown, the
//     only text that keeps a list a list, with a formatted version beside it
//     for an app that shows formatting: the tags the Mac writes (`tidy`).
//
// Comments are in none of it. A link that is not to the web, and a mention,
// are their words: nothing of a workspace means anything in another app.
// Nothing is escaped in the markdown: what reads a paste is a person.

import Foundation

/// A block as a clipboard holds it.
public struct BlockCopy: Equatable, Sendable {
    /// For an app that takes text alone.
    public let text: String
    /// For an app that shows formatting; nil where the text says it all.
    public let html: String?

    public init(text: String, html: String?) {
        self.text = text
        self.html = html
    }

    /// What tells a reader of the formatted version how it is written.
    static let charset = "<meta charset=\"utf-8\">"
}

public extension BlockNode {
    /// What copying the block puts on the clipboard.
    var copied: BlockCopy {
        switch block {
        case .heading(_, let content), .paragraph(let content):
            return BlockCopy(text: content.plainText, html: content.isStyled ? BlockCopy.charset + content.copyHTML : nil)
        case .code(_, let text):
            return BlockCopy(text: text, html: BlockCopy.charset + copyHTML)
        case .image, .html:
            return BlockCopy(text: plainText, html: nil)
        case .driveEmbed:
            return BlockCopy(text: copyLines.joined(separator: "\n"), html: BlockCopy.charset + copyHTML)
        case .blockquote, .callout, .list, .table, .thematicBreak:
            return BlockCopy(text: copyLines.joined(separator: "\n"), html: BlockCopy.charset + copyHTML)
        }
    }
}

/* ---------- As markdown ---------- */

private extension BlockNode {
    /// Blocks one under the other: a blank line between two, and none inside
    /// an item of a tight list.
    static func lines(of nodes: [BlockNode], tight: Bool) -> [String] {
        var out: [String] = []
        for node in nodes {
            if !out.isEmpty, !tight { out.append("") }
            out += node.copyLines
        }
        return out
    }

    static func quoted(_ lines: [String]) -> [String] {
        lines.map { $0.isEmpty ? ">" : "> " + $0 }
    }

    /// The block as lines of markdown source.
    var copyLines: [String] {
        switch block {
        case .heading(let level, let content):
            return [String(repeating: "#", count: level) + " " + content.copyMarkdown]
        case .paragraph(let content):
            return content.copyMarkdown.components(separatedBy: "\n")
        case .blockquote(let inner):
            return Self.quoted(Self.lines(of: inner, tight: false))
        case .callout(let kind, let inner):
            return Self.quoted(["[!" + kind.rawValue.uppercased() + "]"] + Self.lines(of: inner, tight: false))
        case .list(let list):
            var out: [String] = []
            for (index, item) in list.items.enumerated() {
                if index > 0, !list.tight { out.append("") }
                let marker = list.ordered ? "\(list.start + index). " : "- "
                let box = item.task.map { $0 ? "[x] " : "[ ] " } ?? ""
                let indent = String(repeating: " ", count: marker.count)
                let body = Self.lines(of: item.blocks, tight: list.tight)
                if body.isEmpty {
                    out.append(String((marker + box).dropLast()))
                    continue
                }
                for (row, line) in body.enumerated() {
                    if row == 0 {
                        out.append(marker + box + line)
                    } else {
                        out.append(line.isEmpty ? "" : indent + line)
                    }
                }
            }
            return out
        case .code(let language, let text):
            let fence = String(repeating: "`", count: max(3, text.longestBacktickRun + 1))
            return [fence + (language ?? "")] + text.components(separatedBy: "\n") + [fence]
        case .table(let table):
            func row(_ cells: [[Inline]]) -> String {
                // A line break in a cell is the tag, as the Mac writes one.
                let words = cells.map { cell in
                    cell.copyMarkdown.replacingOccurrences(of: "\n", with: "<br>").replacingOccurrences(of: "|", with: "\\|")
                }
                return "| " + words.joined(separator: " | ") + " |"
            }
            let rule = table.header.indices.map { column -> String in
                guard column < table.alignments.count else { return "---" }
                switch table.alignments[column] {
                case .leading: return "---"
                case .center: return ":---:"
                case .trailing: return "---:"
                }
            }
            return [row(table.header), "| " + rule.joined(separator: " | ") + " |"] + table.rows.map { row($0) }
        case .image(let source, let alt):
            return [[Inline.image(source: source, alt: alt)].copyMarkdown]
        case .driveEmbed(let embed):
            // The picture it is written as, its ratio along.
            let title = embed.title.isEmpty ? "" : " \"" + embed.title.replacingOccurrences(of: "\"", with: "\\\"") + "\""
            return ["![" + embed.name + "](" + embed.href + title + ")"]
        case .html(let text):
            return text.components(separatedBy: "\n")
        case .thematicBreak:
            return ["---"]
        }
    }
}

private extension Array where Element == Inline {
    /// The words as markdown source.
    var copyMarkdown: String {
        map { node -> String in
            switch node {
            case .text(let s): return s
            case .code(let s): return s.contains("`") ? "`` " + s + " ``" : "`" + s + "`"
            case .emphasis(let c): return "*" + c.copyMarkdown + "*"
            case .strong(let c): return "**" + c.copyMarkdown + "**"
            case .strikethrough(let c): return "~~" + c.copyMarkdown + "~~"
            case .link(let destination, let c):
                return destination.isWebLink ? "[" + c.copyMarkdown + "](" + destination + ")" : c.copyMarkdown
            case .closedLink(let c), .highlight(_, let c): return c.copyMarkdown
            case .image(let source, let alt): return source.isWebPicture ? "![" + alt + "](" + source + ")" : alt
            case .person(let name, _): return "@" + name
            case .lineBreak: return "\n"
            }
        }.joined()
    }

    /// Whether anything here is more than words: what a formatted version
    /// has that the text has not.
    var isStyled: Bool {
        contains { node -> Bool in
            switch node {
            case .text, .person, .lineBreak: return false
            case .code, .emphasis, .strong, .strikethrough: return true
            case .link(let destination, let c): return destination.isWebLink || c.isStyled
            case .closedLink(let c), .highlight(_, let c): return c.isStyled
            case .image(let source, _): return source.isWebPicture
            }
        }
    }
}

/* ---------- As a formatted version ---------- */

private extension BlockNode {
    static func html(of nodes: [BlockNode]) -> String {
        nodes.map { $0.copyHTML }.joined()
    }

    /// The block in the plain tags another app reads.
    var copyHTML: String {
        switch block {
        case .heading(let level, let content):
            return "<h\(level)>" + content.copyHTML + "</h\(level)>"
        case .paragraph(let content):
            return "<p>" + content.copyHTML + "</p>"
        case .blockquote(let inner):
            return "<blockquote>" + Self.html(of: inner) + "</blockquote>"
        case .callout(let kind, let inner):
            return "<blockquote><p><strong>" + kind.name + "</strong></p>" + Self.html(of: inner) + "</blockquote>"
        case .list(let list):
            let items = list.items.map { item -> String in
                let box = item.task.map { $0 ? "☑ " : "☐ " } ?? ""
                let rest = Array(item.blocks.dropFirst())
                let restAreLists = rest.allSatisfy { node -> Bool in
                    if case .list = node.block { return true }
                    return false
                }
                // A line of words, and the lists under it, are the item itself.
                if let first = item.blocks.first, case .paragraph(let content) = first.block, restAreLists {
                    return "<li>" + box + content.copyHTML + Self.html(of: rest) + "</li>"
                }
                return "<li>" + box + Self.html(of: item.blocks) + "</li>"
            }
            if list.ordered {
                return (list.start == 1 ? "<ol>" : "<ol start=\"\(list.start)\">") + items.joined() + "</ol>"
            }
            return "<ul>" + items.joined() + "</ul>"
        case .code(let language, let text):
            var open = "<pre><code>"
            if let language, !language.isEmpty { open = "<pre><code class=\"language-" + language.htmlEscaped + "\">" }
            return open + text.htmlEscaped + "</code></pre>"
        case .table(let table):
            let body = table.rows.map { table.rowTags("td", $0) }.joined()
            return "<table><thead>" + table.rowTags("th", table.header) + "</thead><tbody>" + body + "</tbody></table>"
        case .image(let source, let alt):
            return "<p>" + [Inline.image(source: source, alt: alt)].copyHTML + "</p>"
        case .driveEmbed(let embed):
            // Outside the app it is a link to the file (`toDOM`, src/driveEmbed.ts).
            return "<p><a href=\"" + embed.href.htmlEscaped + "\">" + (embed.name.isEmpty ? embed.href : embed.name).htmlEscaped + "</a></p>"
        case .html(let text):
            return "<p>" + text.htmlEscaped + "</p>"
        case .thematicBreak:
            return "<hr>"
        }
    }
}

extension TableBlock {
    /// A row of cells in the plain tags another app reads, each column set
    /// to its side.
    fileprivate func rowTags(_ tag: String, _ cells: [[Inline]]) -> String {
        "<tr>" + cells.enumerated().map { column, content -> String in
            var style = ""
            if column < alignments.count {
                switch alignments[column] {
                case .leading: break
                case .center: style = " style=\"text-align: center\""
                case .trailing: style = " style=\"text-align: right\""
                }
            }
            return "<" + tag + style + ">" + content.copyHTML + "</" + tag + ">"
        }.joined() + "</tr>"
    }

    /// One row as a table of its own (Tables.swift): the header row's
    /// cells are header cells there too.
    func rowHTML(_ row: Int) -> String {
        "<table><tbody>" + rowTags(row < 0 ? "th" : "td", cells(row)) + "</tbody></table>"
    }
}

private extension Array where Element == Inline {
    var copyHTML: String {
        map { node -> String in
            switch node {
            case .text(let s): return s.htmlEscaped
            case .code(let s): return "<code>" + s.htmlEscaped + "</code>"
            case .emphasis(let c): return "<em>" + c.copyHTML + "</em>"
            case .strong(let c): return "<strong>" + c.copyHTML + "</strong>"
            case .strikethrough(let c): return "<del>" + c.copyHTML + "</del>"
            case .link(let destination, let c):
                return destination.isWebLink ? "<a href=\"" + destination.htmlEscaped + "\">" + c.copyHTML + "</a>" : c.copyHTML
            case .closedLink(let c), .highlight(_, let c): return c.copyHTML
            case .image(let source, let alt):
                return source.isWebPicture ? "<img src=\"" + source.htmlEscaped + "\" alt=\"" + alt.htmlEscaped + "\">" : alt.htmlEscaped
            case .person(let name, _): return ("@" + name).htmlEscaped
            case .lineBreak: return "<br>"
            }
        }.joined()
    }
}

private extension String {
    /// A picture another app can load: one on the web.
    var isWebPicture: Bool {
        let address = lowercased()
        return address.hasPrefix("https://") || address.hasPrefix("http://")
    }

    /// A link that opens outside a workspace.
    var isWebLink: Bool {
        isWebPicture || lowercased().hasPrefix("mailto:")
    }

    var htmlEscaped: String {
        var out = ""
        for character in self {
            switch character {
            case "&": out += "&amp;"
            case "<": out += "&lt;"
            case ">": out += "&gt;"
            case "\"": out += "&quot;"
            default: out.append(character)
            }
        }
        return out
    }

    /// The longest run of backticks in it: a fence has to be longer.
    var longestBacktickRun: Int {
        var longest = 0
        var run = 0
        for character in self {
            run = character == "`" ? run + 1 : 0
            longest = Swift.max(longest, run)
        }
        return longest
    }
}
