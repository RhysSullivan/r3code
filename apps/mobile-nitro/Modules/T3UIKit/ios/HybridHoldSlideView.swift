internal import NitroModules
internal import NitroUIRenderer
internal import UIKit

final class HybridHoldSlideView: HybridHoldSlideViewSpec {
  typealias AllowedChildrenType = any View

  let view = HoldSlideHostView()
  let layoutNode = LayoutNode()
  var parentReference: (any HybridViewSpec)?
  var gestureRecognizers: [any HybridGestureRecognizerSpec] = []

  var canHold: Bool = false {
    didSet { view.canHold = canHold }
  }

  func setOnStart(listener: (any Callback<(Double, Double), Void>)?) throws {
    view.onStart = listener
  }

  func setOnMove(listener: (any Callback<(Double, Double), Void>)?) throws {
    view.onMove = listener
  }

  func setOnEnd(listener: (any Callback<(Double, Double, Bool), Void>)?) throws {
    view.onEnd = listener
  }

  func tick() throws {
    view.tick()
  }
}

/// Only the press itself lives here: the renderer's own long press does not say where the finger is.
final class HoldSlideHostView: UIView {
  var canHold = false {
    // UIKit cancels a press in progress when its recognizer is turned off.
    didSet { if press.isEnabled != canHold { press.isEnabled = canHold } }
  }
  var onStart: (any Callback<(Double, Double), Void>)?
  var onMove: (any Callback<(Double, Double), Void>)?
  var onEnd: (any Callback<(Double, Double, Bool), Void>)?

  private lazy var press = UILongPressGestureRecognizer(
    target: self, action: #selector(handlePress(_:)))
  private let selection = UISelectionFeedbackGenerator()
  private var isHeld = false
  private var last = CGPoint.zero

  override init(frame: CGRect) {
    super.init(frame: frame)
    // apps/mobile's activateAfterLongPress.
    press.minimumPressDuration = 0.26
    press.isEnabled = false
    addGestureRecognizer(press)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  func tick() {
    selection.selectionChanged()
    selection.prepare()
  }

  override func willMove(toWindow newWindow: UIWindow?) {
    super.willMove(toWindow: newWindow)
    if newWindow == nil { finish(cancelled: true) }
  }

  @objc private func handlePress(_ recognizer: UILongPressGestureRecognizer) {
    switch recognizer.state {
    case .began:
      last = recognizer.location(in: nil)
      isHeld = true
      selection.prepare()
      onStart?.callAndForget(Double(last.x), Double(last.y))
    case .changed:
      guard isHeld else { return }
      last = recognizer.location(in: nil)
      onMove?.callAndForget(Double(last.x), Double(last.y))
    case .ended:
      last = recognizer.location(in: nil)
      finish(cancelled: false)
    case .cancelled, .failed:
      finish(cancelled: true)
    default:
      break
    }
  }

  private func finish(cancelled: Bool) {
    guard isHeld else { return }
    isHeld = false
    onEnd?.callAndForget(Double(last.x), Double(last.y), cancelled)
  }
}
