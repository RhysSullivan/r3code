internal import NitroModules
internal import NitroUIRenderer
internal import QuartzCore
internal import UIKit

final class HybridHoldDragView: HybridHoldDragViewSpec {
  typealias AllowedChildrenType = any View

  let view = HoldDragHostView()
  let layoutNode = LayoutNode()
  var parentReference: (any HybridViewSpec)?
  var gestureRecognizers: [any HybridGestureRecognizerSpec] = []

  var canHold: Bool = false {
    didSet { view.canHold = canHold }
  }

  var bottomInset: Double = 0 {
    didSet { view.bottomInset = CGFloat(bottomInset) }
  }

  var accessibilityMenu: [MenuItem] = [] {
    didSet { view.accessibilityMenu = accessibilityMenu }
  }

  func setOnStart(listener: (any Callback<(Double), Void>)?) throws {
    view.onStart = listener
  }

  func setOnMove(listener: (any Callback<(Double), Void>)?) throws {
    view.onMove = listener
  }

  func setOnEnd(listener: (any Callback<(Bool), Void>)?) throws {
    view.onEnd = listener
  }

  func setOnAccessibilityAction(listener: (any Callback<(String), Void>)?) throws {
    view.onAccessibilityAction = listener
  }

  func setRoom(above: Double, below: Double) throws {
    view.setRoom(above: CGFloat(above), below: CGFloat(below))
  }

  func tick() throws {
    view.tick()
  }
}

/// apps/mobile's useTopicProjectDrag: a long press that began can only end as a drag or as a hold,
/// so no second recognizer has to be told which of the two it was. UIKit prevents the row's own tap
/// and the list's scrolling once the press begins.
final class HoldDragHostView: UIView {
  /// How close to an edge the list starts to scroll, and how fast at most, in points a second.
  private static let edge: CGFloat = 48
  private static let maxScrollSpeed: CGFloat = 500

  var canHold = false {
    didSet { if press.isEnabled != canHold { press.isEnabled = canHold } }
  }
  var bottomInset: CGFloat = 0
  var accessibilityMenu: [MenuItem] = [] {
    didSet { cachedAccessibilityActions = nil }
  }
  var onStart: (any Callback<(Double), Void>)?
  var onMove: (any Callback<(Double), Void>)?
  var onEnd: (any Callback<(Bool), Void>)?
  var onAccessibilityAction: (any Callback<(String), Void>)?

  private lazy var press = UILongPressGestureRecognizer(
    target: self, action: #selector(handlePress(_:)))
  private let impact = UIImpactFeedbackGenerator(style: .medium)
  private let selection = UISelectionFeedbackGenerator()
  private weak var scrollView: UIScrollView?
  private var scrollLink: CADisplayLink?
  /// The finger in the scrolled content, so that scrolling under a resting finger counts as a move.
  private var startY: CGFloat = 0
  private var room: (above: CGFloat, below: CGFloat) = (0, 0)
  private var isHeld = false
  private var cachedAccessibilityActions: [UIAccessibilityCustomAction]?

  override init(frame: CGRect) {
    super.init(frame: frame)
    // UIKit's own time before it lifts something, so a slow scroll does not pick a row up.
    press.minimumPressDuration = 0.5
    press.isEnabled = false
    addGestureRecognizer(press)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  func setRoom(above: CGFloat, below: CGFloat) {
    room = (max(above, 0), max(below, 0))
  }

  func tick() {
    selection.selectionChanged()
    selection.prepare()
  }

  override func willMove(toWindow newWindow: UIWindow?) {
    super.willMove(toWindow: newWindow)
    if newWindow == nil { finish(cancelled: true) }
  }

  // MARK: Dragging

  @objc private func handlePress(_ recognizer: UILongPressGestureRecognizer) {
    switch recognizer.state {
    case .began:
      scrollView = enclosingScrollView()
      startY = fingerY()
      room = (0, 0)
      isHeld = true
      impact.impactOccurred()
      selection.prepare()
      onStart?.callAndForget(Double(recognizer.location(in: self).y))
    case .changed:
      reportMove()
      updateScrolling()
    case .ended:
      reportMove()
      finish(cancelled: false)
    case .cancelled, .failed:
      finish(cancelled: true)
    default:
      break
    }
  }

  private func finish(cancelled: Bool) {
    stopScrolling()
    guard isHeld else { return }
    isHeld = false
    onEnd?.callAndForget(cancelled)
  }

  private func reportMove() {
    guard isHeld else { return }
    onMove?.callAndForget(Double(distance()))
  }

  private func distance() -> CGFloat {
    min(max(fingerY() - startY, -room.above), room.below)
  }

  private func fingerY() -> CGFloat {
    if let scrollView { return press.location(in: scrollView).y }
    return press.location(in: nil).y
  }

  private func enclosingScrollView() -> UIScrollView? {
    var ancestor = superview
    while let view = ancestor {
      if let scrollView = view as? UIScrollView { return scrollView }
      ancestor = view.superview
    }
    return nil
  }

  // MARK: Scrolling at the edges

  /// Points a second for where the finger is now, or 0 away from the edges and at their end.
  private func scrollSpeed(in scrollView: UIScrollView) -> CGFloat {
    let visible = scrollView.bounds.inset(by: scrollView.adjustedContentInset)
    let finger = fingerY()
    let above = visible.minY + Self.edge - finger
    let below = finger - (visible.maxY - bottomInset - Self.edge)
    let depth = above > 0 ? -above : max(below, 0)
    return min(max(depth / Self.edge, -1), 1) * Self.maxScrollSpeed
  }

  /// Past the first or last row there is nowhere left to drop it, nor past the list's own end.
  private func scrollStep(in scrollView: UIScrollView, elapsed: CGFloat) -> CGFloat {
    let step = scrollSpeed(in: scrollView) * elapsed
    let moved = distance()
    let insets = scrollView.adjustedContentInset
    let offset = scrollView.contentOffset.y
    if step < 0 {
      return max(step, -(room.above + moved), min(-insets.top - offset, 0))
    }
    let end = scrollView.contentSize.height + insets.bottom - scrollView.bounds.height
    return min(step, room.below - moved, max(end - offset, 0))
  }

  private func updateScrolling() {
    guard isHeld, scrollLink == nil, let scrollView, scrollStep(in: scrollView, elapsed: 0.016) != 0
    else { return }
    let link = CADisplayLink(target: self, selector: #selector(scrollFrame(_:)))
    link.add(to: .main, forMode: .common)
    scrollLink = link
  }

  @objc private func scrollFrame(_ link: CADisplayLink) {
    let elapsed = min(CGFloat(link.targetTimestamp - link.timestamp), 0.032)
    guard isHeld, let scrollView else {
      stopScrolling()
      return
    }
    let step = scrollStep(in: scrollView, elapsed: elapsed)
    guard step != 0 else {
      stopScrolling()
      return
    }
    scrollView.contentOffset.y += step
    reportMove()
  }

  /// A display link holds its target, so it must end with the drag.
  private func stopScrolling() {
    scrollLink?.invalidate()
    scrollLink = nil
  }

  // MARK: Accessibility

  override var accessibilityCustomActions: [UIAccessibilityCustomAction]? {
    get {
      if let cachedAccessibilityActions { return cachedAccessibilityActions }
      let actions = accessibilityMenu.map { item in
        UIAccessibilityCustomAction(name: item.title) { [weak self] _ in
          self?.onAccessibilityAction?.callAndForget(item.id)
          return true
        }
      }
      cachedAccessibilityActions = actions
      return actions
    }
    set { cachedAccessibilityActions = newValue }
  }
}
