internal import Foundation
internal import UIKit

/// A project's emoji or letters as a square picture, in the proportions of the thread list's icon.
enum GlyphRasterizer {
  static func png(
    _ text: String, foreground: UIColor?, background: UIColor?, pixelSize: Double
  ) -> Data {
    let size = CGSize(width: pixelSize, height: pixelSize)
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    format.opaque = false
    return UIGraphicsImageRenderer(size: size, format: format).pngData { _ in
      if let background {
        background.setFill()
        UIBezierPath(roundedRect: CGRect(origin: .zero, size: size), cornerRadius: pixelSize / 4)
          .fill()
      }
      let scale = background == nil ? 0.8 : text.count == 1 ? 0.6 : 0.515625
      let string = NSAttributedString(
        string: text,
        attributes: [
          .font: UIFont.monospacedSystemFont(ofSize: pixelSize * scale, weight: .bold),
          .foregroundColor: foreground ?? UIColor.label,
        ])
      let bounds = string.size()
      string.draw(
        at: CGPoint(x: (pixelSize - bounds.width) / 2, y: (pixelSize - bounds.height) / 2))
    }
  }
}
