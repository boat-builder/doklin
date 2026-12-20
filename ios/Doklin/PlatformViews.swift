// What is shown through a system view rather than drawn: a PDF. Everything
// here is UIKit and PDFKit.

import PDFKit
import SwiftUI
import UIKit

/// A PDF, paged and zoomable — or nil when the bytes are not one.
struct PDFPages: UIViewRepresentable {
    private let document: PDFDocument

    init?(data: Data) {
        guard let document = PDFDocument(data: data) else { return nil }
        self.document = document
    }

    func makeUIView(context: Context) -> PDFView {
        let view = PDFView()
        view.autoScales = true
        view.document = document
        return view
    }

    func updateUIView(_ view: PDFView, context: Context) {
        if view.document !== document { view.document = document }
    }
}
