import ExpoModulesCore
import UIKit
import UniformTypeIdentifiers

final class T3PresentationSources {
  private class Entry {
    weak var view: UIView?
    init(_ view: UIView) { self.view = view }
  }

  /// The same file embedded twice registers twice; removing one copy keeps the other.
  private var entries: [String: [Entry]] = [:]

  func register(_ view: UIView, identifier: String) {
    var list = (entries[identifier] ?? []).filter { $0.view != nil && $0.view !== view }
    list.append(Entry(view))
    entries[identifier] = list
  }

  func remove(_ view: UIView, identifier: String) {
    let list = (entries[identifier] ?? []).filter { $0.view != nil && $0.view !== view }
    entries[identifier] = list.isEmpty ? nil : list
  }

  func view(for identifier: String) -> UIView? {
    let views = (entries[identifier] ?? []).compactMap(\.view)
    // Prefer an on-screen copy, the latest first; use the child bounds, not the wrapper's stretched ones.
    let source = views.last(where: { view in
      guard let window = view.window else { return false }
      return window.bounds.intersects(view.convert(view.bounds, to: window))
    }) ?? views.last
    return source?.subviews.first
  }
}

final class T3PresentationSourceView: ExpoView {
  weak var sources: T3PresentationSources?
  private let mediaDrag = T3MediaDrag()
  var dragMedia: [String: String]? {
    didSet {
      mediaDrag.source = { [weak self] in
        guard let media = self?.dragMedia, let uri = media["uri"], let url = URL(string: uri),
          let name = media["name"], let mime = media["mimeType"] else { return nil }
        return T3MediaDrag.provider(url: url, name: name, mime: mime)
      }
      mediaDrag.attach(to: dragMedia == nil ? nil : self)
    }
  }
  var identifier = "" {
    didSet {
      sources?.remove(self, identifier: oldValue)
      if !identifier.isEmpty { sources?.register(self, identifier: identifier) }
    }
  }

  deinit {
    sources?.remove(self, identifier: identifier)
  }
}

final class T3ContextSheetSizeView: ExpoView {
  var contentHeight: CGFloat = 0 {
    didSet { updateSheet() }
  }
  private weak var configuredSheet: UISheetPresentationController?
  private var appliedHeight: CGFloat = 0

  override func didMoveToWindow() {
    super.didMoveToWindow()
    // The modal's presentation controller is attached after the content view.
    DispatchQueue.main.async { [weak self] in self?.updateSheet() }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    updateSheet()
  }

  private func updateSheet() {
    guard window != nil, contentHeight > 0 else { return }
    var responder: UIResponder? = self
    while let current = responder {
      if let controller = current as? UIViewController,
         controller.presentingViewController != nil,
         let sheet = controller.sheetPresentationController {
        guard configuredSheet !== sheet || abs(appliedHeight - contentHeight) > 1 else { return }
        configuredSheet = sheet
        appliedHeight = contentHeight
        let height = contentHeight
        let identifier = UISheetPresentationController.Detent.Identifier("t3-context-content")
        sheet.animateChanges {
          sheet.detents = [.custom(identifier: identifier) { context in
            min(height, context.maximumDetentValue * 0.92)
          }]
          sheet.selectedDetentIdentifier = identifier
          sheet.prefersGrabberVisible = true
          sheet.prefersScrollingExpandsWhenScrolledToEdge = false
        }
        return
      }
      responder = current.next
    }
  }
}

func presentFileShare(
  url: URL,
  title: String,
  source: UIView?,
  presenter: UIViewController,
  promise: Promise
) throws {
  guard url.isFileURL, FileManager.default.isReadableFile(atPath: url.path) else {
    throw NSError(
      domain: "T3NativePresentation",
      code: 1,
      userInfo: [NSLocalizedDescriptionKey: "The file is no longer available."]
    )
  }

  guard let origin = source ?? presenter.view else {
    throw NSError(
      domain: "T3NativePresentation",
      code: 2,
      userInfo: [NSLocalizedDescriptionKey: "The presenting screen is no longer open."]
    )
  }

  let activity = UIActivityViewController(activityItems: [url], applicationActivities: nil)
  activity.title = title
  activity.overrideUserInterfaceStyle = source?.traitCollection.userInterfaceStyle
    ?? presenter.traitCollection.userInterfaceStyle
  activity.completionWithItemsHandler = { _, _, _, _ in promise.resolve(nil) }
  if presenter.traitCollection.userInterfaceIdiom == .pad {
    activity.popoverPresentationController?.sourceView = origin
    activity.popoverPresentationController?.sourceRect = source?.bounds
      ?? CGRect(x: origin.bounds.midX, y: origin.bounds.midY, width: 1, height: 1)
  } else {
    // Let UIKit adapt the remote share scene to the phone, not an anchored popover.
    activity.modalPresentationStyle = .automatic
  }
  presenter.present(activity, animated: true)
}

/// Offer only the original media bytes. The source URL can contain a private access token.
final class T3MediaDrag: NSObject, UIDragInteractionDelegate {
  var source: (() -> NSItemProvider?)?
  private lazy var interaction = UIDragInteraction(delegate: self)

  func attach(to view: UIView?) {
    guard interaction.view !== view else { return }
    interaction.view?.removeInteraction(interaction)
    interaction.isEnabled = true
    view?.addInteraction(interaction)
  }

  func dragInteraction(_ interaction: UIDragInteraction, itemsForBeginning session: UIDragSession) -> [UIDragItem] {
    guard let provider = source?() else { return [] }
    return [UIDragItem(itemProvider: provider)]
  }

  static func provider(url: URL, name: String, mime: String) -> NSItemProvider? {
    guard ["file", "data", "http", "https"].contains(url.scheme?.lowercased() ?? "") else { return nil }
    let filename = (name as NSString).lastPathComponent as NSString
    let namedType = UTType(filenameExtension: filename.pathExtension)
    let inlineType = url.scheme == "data" ? url.absoluteString.prefix(80).dropFirst(5).prefix { $0 != ";" && $0 != "," } : nil
    let types = [
      mime.hasSuffix("/*") ? nil : UTType(mimeType: mime), namedType,
      inlineType.flatMap { UTType(mimeType: String($0)) }, UTType(filenameExtension: url.pathExtension),
    ]
    let type = types.compactMap { $0 }.first { $0.conforms(to: .movie) || $0.conforms(to: .image) }
      ?? (mime == "image/*" ? .image : mime == "video/*" ? .movie : nil)
    guard let type else { return nil }
    let stem = filename.deletingPathExtension
    let ext = namedType == type ? filename.pathExtension : type.preferredFilenameExtension ?? ""
    let title = (stem.isEmpty ? "Media" : stem) + (ext.isEmpty ? "" : "." + ext)
    let provider = NSItemProvider()
    provider.suggestedName = title
    provider.registerFileRepresentation(forTypeIdentifier: type.identifier, fileOptions: [], visibility: .all) { complete in
      let progress = Progress(totalUnitCount: 1)
      let task = Task {
        do {
          let file = try await T3NativeFilePresentation.prepareFile(url: url, title: title)
          defer { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
          try Task.checkCancellation()
          complete(file, false, nil)
          progress.completedUnitCount = 1
        } catch {
          complete(nil, false, URLError(Task.isCancelled ? .cancelled : .cannotLoadFromNetwork))
        }
      }
      progress.cancellationHandler = { task.cancel() }
      return progress
    }
    return provider
  }
}
