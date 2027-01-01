internal import NitroLayout
internal import NitroModules
internal import NitroUIRenderer
internal import UIKit

final class HybridOutputTextView: HybridOutputTextViewSpec {
  typealias AllowedChildrenType = Never

  let view = OutputTextHostView(frame: .zero, textContainer: nil)
  let layoutNode = LayoutNode()
  var parentReference: (any HybridViewSpec)?
  var gestureRecognizers: [any HybridGestureRecognizerSpec] = []

  override init() throws {
    try super.init()
    // The hybrid keeps the view alive, and the deinit takes the callback off again.
    let context = Unmanaged.passUnretained(view).toOpaque()
    NLSetMeasureCallback(layoutNode.ref, context) { context, width, widthMode, height, heightMode in
      guard let context else { return NLSize(width: 0, height: 0) }
      let view = Unmanaged<OutputTextHostView>.fromOpaque(context).takeUnretainedValue()
      if !view.wraps {
        let size = view.unwrappedSize()
        return NLSize(
          width: widthMode == NLMeasureExactly ? width : Float(size.width),
          height: heightMode == NLMeasureExactly ? height : Float(size.height))
      }
      guard widthMode != NLMeasureUndefined, width.isFinite else { return NLSize(width: 0, height: 0) }
      var measured = Float(view.measuredHeight(forWidth: CGFloat(width)))
      if heightMode == NLMeasureExactly {
        measured = height
      } else if heightMode == NLMeasureAtMost {
        measured = min(measured, height)
      }
      return NLSize(width: width, height: measured)
    }
  }

  deinit {
    NLSetMeasureCallback(layoutNode.ref, nil, nil)
  }

  var spansJson: String = "" { didSet { if spansJson != oldValue { update { $0.spansJson = spansJson } } } }
  var color: String = "" { didSet { if color != oldValue { update { $0.color = cssColor(color) ?? .label } } } }
  var fontName: String = "" { didSet { if fontName != oldValue { update { $0.fontName = fontName } } } }
  var fontSize: Double = 12 { didSet { if fontSize != oldValue { update { $0.fontSize = CGFloat(fontSize) } } } }
  var lineHeight: Double = 18 {
    didSet { if lineHeight != oldValue { update { $0.lineHeight = CGFloat(lineHeight) } } }
  }
  var maxHeight: Double = 240 {
    didSet {
      guard maxHeight != oldValue else { return }
      view.maxHeight = CGFloat(maxHeight)
      layoutNode.markDirty()
    }
  }
  var followsEnd: Bool = false { didSet { view.followsEnd = followsEnd } }
  var wraps: Bool = true { didSet { if wraps != oldValue { update { $0.wraps = wraps } } } }
  var isInteractive: Bool = true { didSet { view.isUserInteractionEnabled = isInteractive } }

  private func update(_ change: (OutputTextHostView) -> Void) {
    change(view)
    view.isStale = true
    view.setNeedsLayout()
    layoutNode.markDirty()
  }
}

/// Builds its text once per change, however many props changed, at the next measurement or layout.
final class OutputTextHostView: UITextView {
  private struct Style: Decodable {
    var color: String?
    var backgroundColor: String?
    var fontWeight: String?
    var fontStyle: String?
    var opacity: Double?
    var textDecorationLine: String?
  }

  private struct Span: Decodable {
    let text: String
    var style: Style?
    var gap: Double?
  }

  /// This close to the end counts as being there, as in apps/mobile.
  private static let followSlack: CGFloat = 8

  var spansJson = ""
  var color: UIColor = .label
  var fontName = ""
  var fontSize: CGFloat = 12
  var lineHeight: CGFloat = 18
  var maxHeight: CGFloat = 240
  var followsEnd = false
  var wraps = true
  var isStale = false
  private var scrollsToEnd = false
  private var lastLayoutSize = CGSize.zero

  // TextKit 2 only estimates how high text off screen is, so following the end would jump.
  override init(frame: CGRect, textContainer: NSTextContainer?) {
    let storage = NSTextStorage()
    let manager = NSLayoutManager()
    let container = NSTextContainer(size: CGSize(width: 0, height: CGFloat.greatestFiniteMagnitude))
    container.widthTracksTextView = true
    container.lineFragmentPadding = 0
    manager.addTextContainer(container)
    storage.addLayoutManager(manager)
    super.init(frame: frame, textContainer: container)
    isEditable = false
    backgroundColor = .clear
    textContainerInset = .zero
    contentInsetAdjustmentBehavior = .never
    isDirectionalLockEnabled = true
    // The status bar scrolls the chat, not the output in it.
    scrollsToTop = false
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  func measuredHeight(forWidth width: CGFloat) -> CGFloat {
    rebuildIfStale()
    guard textStorage.length > 0, width > 0 else { return 0 }
    // Long output is as high as it may get, which needs no text layout.
    let hardLines = textStorage.string.utf8.reduce(1) { $1 == 0x0A ? $0 + 1 : $0 }
    if CGFloat(hardLines) * lineHeight >= maxHeight { return maxHeight }
    let size = sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
    return min(ceil(size.height), maxHeight)
  }

  /// The size of the text with every line on one row.
  func unwrappedSize() -> CGSize {
    rebuildIfStale()
    guard textStorage.length > 0 else { return .zero }
    let unbounded = CGSize(width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude)
    let bounds = textStorage.boundingRect(
      with: unbounded, options: [.usesLineFragmentOrigin, .usesFontLeading], context: nil)
    // A point more, so that rounding never breaks the longest line.
    return CGSize(width: ceil(bounds.width) + 1, height: min(ceil(bounds.height), maxHeight))
  }

  override func layoutSubviews() {
    rebuildIfStale()
    if followsEnd, lastLayoutSize != bounds.size { scrollsToEnd = scrollsToEnd || isAtEnd(lastLayoutSize) }
    super.layoutSubviews()
    lastLayoutSize = bounds.size
    guard scrollsToEnd, !isTracking, !isDecelerating else { return }
    scrollsToEnd = false
    let end = max(0, contentSize.height - bounds.height)
    if abs(contentOffset.y - end) > 0.5 { contentOffset.y = end }
  }

  private func isAtEnd(_ size: CGSize) -> Bool {
    contentSize.height - contentOffset.y - size.height <= Self.followSlack
  }

  private func rebuildIfStale() {
    guard isStale else { return }
    isStale = false
    scrollsToEnd = followsEnd && isAtEnd(bounds.size)
    let spans = (try? JSONDecoder().decode([Span].self, from: Data(spansJson.utf8))) ?? []
    let base = UIFont(name: fontName, size: fontSize) ?? .monospacedSystemFont(ofSize: fontSize, weight: .regular)
    let paragraph = NSMutableParagraphStyle()
    paragraph.minimumLineHeight = lineHeight
    paragraph.maximumLineHeight = lineHeight
    let baseline = max(0, (lineHeight - base.lineHeight) / 2)
    let result = NSMutableAttributedString()
    for span in spans {
      let style = span.style ?? Style()
      let foreground = style.color.flatMap(cssColor) ?? color
      var attributes: [NSAttributedString.Key: Any] = [
        .font: font(base, bold: style.fontWeight != nil, italic: style.fontStyle == "italic"),
        .foregroundColor: style.opacity.map { foreground.withAlphaComponent(CGFloat($0)) } ?? foreground,
        .paragraphStyle: paragraph,
        .baselineOffset: baseline,
      ]
      if let background = style.backgroundColor.flatMap(cssColor) { attributes[.backgroundColor] = background }
      let decoration = style.textDecorationLine ?? ""
      if decoration.contains("underline") { attributes[.underlineStyle] = NSUnderlineStyle.single.rawValue }
      if decoration.contains("line-through") {
        attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
      }
      let start = result.length
      result.append(NSAttributedString(string: span.text, attributes: attributes))
      if let gap = span.gap, gap > 0, result.length > start {
        let spaced = paragraph.mutableCopy() as! NSMutableParagraphStyle
        spaced.paragraphSpacingBefore = CGFloat(gap)
        let first = (result.string as NSString).paragraphRange(for: NSRange(location: start, length: 0))
        result.addAttribute(.paragraphStyle, value: spaced, range: first)
      }
    }
    // Text that only grew keeps what the user has selected in it.
    let selection = selectedRange
    let keepsSelection = selection.length > 0 && result.string.hasPrefix(textStorage.string)
    attributedText = result
    if keepsSelection { selectedRange = selection }
  }

  private func font(_ base: UIFont, bold: Bool, italic: Bool) -> UIFont {
    guard bold || italic else { return base }
    var traits: UIFontDescriptor.SymbolicTraits = base.fontDescriptor.symbolicTraits
    if bold { traits.insert(.traitBold) }
    if italic { traits.insert(.traitItalic) }
    return base.fontDescriptor.withSymbolicTraits(traits).map { UIFont(descriptor: $0, size: base.pointSize) } ?? base
  }
}
