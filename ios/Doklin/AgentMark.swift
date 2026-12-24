import SwiftUI
import UIKit

/// An agent's face: a square with a bot on it, on a colour of its name's, so
/// nobody takes it for a person. The Mac's (src/Avatar.tsx: change both).
struct AgentMark: View {
    let name: String
    let size: CGFloat

    var body: some View {
        Image("bot")
            .resizable()
            .scaledToFit()
            .foregroundStyle(.white)
            .frame(width: size * 0.64, height: size * 0.64)
            .frame(width: size, height: size)
            // The Mac's hsl(<hue> 40% 46%).
            .background(Color(hue: Self.hue(name), saturation: 0.571, brightness: 0.644), in: RoundedRectangle(cornerRadius: size * 0.24, style: .continuous))
            .accessibilityHidden(true)
    }

    private static func hue(_ name: String) -> Double {
        Double(name.unicodeScalars.reduce(0) { ($0 * 31 + Int($1.value)) % 360 }) / 360
    }

    /// The bot, inside a line of `style`: as large as its text is, in the
    /// colour given to it.
    static func inline(_ style: UIFont.TextStyle = .body) -> Text {
        let side = UIFont.preferredFont(forTextStyle: style).pointSize
        let frame = CGRect(x: 0, y: 0, width: side, height: side)
        let drawn = UIGraphicsImageRenderer(size: frame.size).image { _ in UIImage(named: "bot")?.draw(in: frame) }
        return Text(Image(uiImage: drawn).renderingMode(.template)).baselineOffset(-side * 0.12)
    }
}
