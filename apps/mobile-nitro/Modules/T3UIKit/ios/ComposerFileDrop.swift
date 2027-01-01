internal import UIKit
internal import UniformTypeIdentifiers

/// apps/mobile's file drags into the composer. Text and links keep UIKit's insertion and caret.
enum ComposerFileDrop {
  /// How to load each provider of a drop of files only, where nil is an image; nil for any other
  /// drop, and for one of images only.
  static func types(of providers: [NSItemProvider]) -> [UTType?]? {
    let types = providers.compactMap(fileType)
    guard types.count == providers.count, types.contains(where: { !$0.conforms(to: .image) })
    else { return nil }
    return zip(providers, types).map { provider, type in
      type.conforms(to: .image) && provider.canLoadObject(ofClass: UIImage.self) ? nil : type
    }
  }

  static func fileType(of provider: NSItemProvider) -> UTType? {
    let name = provider.suggestedName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let types = provider.registeredTypeIdentifiers.compactMap { UTType($0) }
    guard !types.contains(where: { $0.conforms(to: .directory) }) else { return nil }
    let fileExtension = (name as NSString).pathExtension
    let namedType = fileExtension.isEmpty ? nil : UTType(filenameExtension: fileExtension)
    let hasFile = namedType != nil || types.contains(.fileURL)
    let candidates = types.filter {
      $0.conforms(to: .data) && !$0.conforms(to: .url)
        && (hasFile || (!$0.conforms(to: .text) && !$0.conforms(to: .html)))
    }
    return candidates.first { $0 == namedType } ?? candidates.first { $0 != .data }
      ?? candidates.first
  }
}
