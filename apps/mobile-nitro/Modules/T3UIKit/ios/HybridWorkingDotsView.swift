internal import NitroModules
internal import NitroUIRenderer
internal import UIKit

final class HybridWorkingDotsView: HybridWorkingDotsViewSpec {
  typealias AllowedChildrenType = Never

  let view = WorkingDotsHostView()
  let layoutNode = LayoutNode()
  var parentReference: (any HybridViewSpec)?
  var gestureRecognizers: [any HybridGestureRecognizerSpec] = []

  var color: String = "" {
    didSet {
      guard color != oldValue else { return }
      view.color = cssColor(color) ?? .secondaryLabel
    }
  }
}

/// One dot, copied four times. Its animation runs in the render server, so the app does no work
/// while the dots move, and the low frame rate leaves the display at rest between two steps.
final class WorkingDotsHostView: UIView {
  private static let dots = 4
  private static let dotSize: CGFloat = 4
  private static let spacing: CGFloat = 8
  private static let stepInterval: CFTimeInterval = 0.22
  /// One for each dot, then a rest.
  private static let steps = dots + 2
  private static let dimmed: Float = 0.45
  private static let animationKey = "working"

  private let replicator = CAReplicatorLayer()
  private let dot = CALayer()

  var color: UIColor = .secondaryLabel {
    didSet { withoutActions { dot.backgroundColor = color.cgColor } }
  }

  override init(frame: CGRect) {
    super.init(frame: frame)
    isUserInteractionEnabled = false
    dot.bounds = CGRect(x: 0, y: 0, width: Self.dotSize, height: Self.dotSize)
    dot.cornerRadius = Self.dotSize / 2
    dot.opacity = Self.dimmed
    dot.backgroundColor = color.cgColor
    replicator.instanceCount = Self.dots
    replicator.instanceDelay = Self.stepInterval
    replicator.instanceTransform = CATransform3DMakeTranslation(Self.spacing, 0, 0)
    replicator.addSublayer(dot)
    layer.addSublayer(replicator)
    let center = NotificationCenter.default
    for name in [
      UIApplication.didBecomeActiveNotification, UIApplication.willResignActiveNotification,
      UIAccessibility.reduceMotionStatusDidChangeNotification,
    ] {
      center.addObserver(self, selector: #selector(updateRunning), name: name, object: nil)
    }
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    updateRunning()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    withoutActions {
      replicator.frame = bounds
      dot.position = CGPoint(x: Self.dotSize / 2, y: bounds.midY)
    }
  }

  @objc private func updateRunning() {
    let running =
      window != nil && UIApplication.shared.applicationState == .active
      && !UIAccessibility.isReduceMotionEnabled
    guard running else {
      dot.removeAnimation(forKey: Self.animationKey)
      return
    }
    // The system drops animations of an app in the background, so ask the layer and not a flag.
    guard dot.animation(forKey: Self.animationKey) == nil else { return }
    let animation = CAKeyframeAnimation(keyPath: "opacity")
    animation.values = [1, Self.dimmed]
    animation.keyTimes = [0, NSNumber(value: 1 / Double(Self.steps)), 1]
    animation.calculationMode = .discrete
    animation.duration = Self.stepInterval * Double(Self.steps)
    animation.repeatCount = .infinity
    animation.preferredFrameRateRange = CAFrameRateRange(minimum: 8, maximum: 15, preferred: 0)
    dot.add(animation, forKey: Self.animationKey)
  }

  private func withoutActions(_ change: () -> Void) {
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    change()
    CATransaction.commit()
  }
}
