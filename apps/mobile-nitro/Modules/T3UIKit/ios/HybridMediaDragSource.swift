internal import NitroModules
internal import NitroUIRenderer
internal import UIKit
internal import UniformTypeIdentifiers

final class HybridMediaDragSource: HybridMediaDragSourceSpec {
  private let drag = MediaDrag()

  func attach(view: any HybridViewSpec, source: String, name: String, mimeType: String) throws {
    DispatchQueue.main.async { [drag] in
      MainActor.assumeIsolated {
        drag.provider = {
          MediaDrag.provider(source: source, name: name, mimeType: mimeType)
        }
        drag.attach(to: view.view as UIView)
      }
    }
  }

  func detach() throws {
    DispatchQueue.main.async { [drag] in
      MainActor.assumeIsolated { drag.attach(to: nil) }
    }
  }
}

/// apps/mobile's T3MediaDrag: offers only the original media bytes.
final class MediaDrag: NSObject, UIDragInteractionDelegate, @unchecked Sendable {
  var provider: (() -> NSItemProvider?)?
  @MainActor private lazy var interaction = UIDragInteraction(delegate: self)

  @MainActor func attach(to view: UIView?) {
    guard interaction.view !== view else { return }
    interaction.view?.removeInteraction(interaction)
    // Off by default on iPhone.
    interaction.isEnabled = true
    view?.addInteraction(interaction)
  }

  func dragInteraction(
    _ interaction: UIDragInteraction, itemsForBeginning session: any UIDragSession
  ) -> [UIDragItem] {
    provider?().map { [UIDragItem(itemProvider: $0)] } ?? []
  }

  static func provider(source: String, name: String, mimeType: String) -> NSItemProvider? {
    let url = URL(string: source).flatMap { $0.scheme == nil ? nil : $0 } ?? cacheFileURL(source)
    guard let url, ["file", "data", "http", "https"].contains(url.scheme?.lowercased() ?? "")
    else { return nil }
    let fileName = (name as NSString).lastPathComponent as NSString
    let namedType = UTType(filenameExtension: fileName.pathExtension)
    let types = [
      mimeType.hasSuffix("/*") ? nil : UTType(mimeType: mimeType), namedType,
      UTType(filenameExtension: url.pathExtension),
    ]
    let type =
      types.compactMap { $0 }.first { $0.conforms(to: .movie) || $0.conforms(to: .image) }
      ?? (mimeType == "image/*" ? .image : mimeType == "video/*" ? .movie : nil)
    guard let type else { return nil }
    let stem = fileName.deletingPathExtension
    let fileExtension =
      namedType == type ? fileName.pathExtension : type.preferredFilenameExtension ?? ""
    let title =
      (stem.isEmpty ? "Media" : stem) + (fileExtension.isEmpty ? "" : ".\(fileExtension)")
    let provider = NSItemProvider()
    provider.suggestedName = title
    provider.registerFileRepresentation(
      forTypeIdentifier: type.identifier, fileOptions: [], visibility: .all
    ) { complete in
      let progress = Progress(totalUnitCount: 1)
      let task = Task {
        do {
          let file = try await T3NativeImageViewer.prepareFile(url: url, title: title)
          // The receiver has its own copy once `complete` returns.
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
