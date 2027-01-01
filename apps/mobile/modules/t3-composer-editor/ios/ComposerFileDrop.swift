import Foundation
import UniformTypeIdentifiers

/// Claim only file drags. Text and links keep UIKit's normal insertion and caret behavior.
struct ComposerFileDrop {
  let provider: NSItemProvider
  let type: UTType
  let suggestedName: String?

  init?(_ provider: NSItemProvider) {
    let name = provider.suggestedName?.trimmingCharacters(in: .whitespacesAndNewlines)
    let types = provider.registeredTypeIdentifiers.compactMap { UTType($0) }
    let ext = (name as NSString?)?.pathExtension ?? ""
    let namedType = ext.isEmpty ? nil : UTType(filenameExtension: ext)
    let hasFile = namedType != nil || types.contains(.fileURL)
    let candidates = types.filter {
      $0.conforms(to: .data) && !$0.conforms(to: .url) && !$0.conforms(to: .directory) &&
        (hasFile || (!$0.conforms(to: .text) && !$0.conforms(to: .html)))
    }
    guard !types.contains(where: { $0.conforms(to: .directory) }),
          let type = candidates.first(where: { $0 == namedType }) ??
            candidates.first(where: { $0 != .data }) ?? candidates.first else { return nil }
    self.provider = provider
    self.type = type
    self.suggestedName = name?.isEmpty == false ? name : nil
  }

  // The provider revokes its temporary URL when the callback returns. Stage a private copy
  // using the same cache naming convention and cleanup path as expo-document-picker.
  private func stage(_ source: URL?) -> [String: String] {
    let raw = suggestedName ?? source?.lastPathComponent ?? "file"
    var name = (raw as NSString).lastPathComponent
    let ext = type.preferredFilenameExtension ?? source?.pathExtension ?? ""
    if (name as NSString).pathExtension.isEmpty && !ext.isEmpty { name += "." + ext }
    let failed = ["name": name, "uri": ""]
    guard let source, source.isFileURL,
          let values = try? source.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey]),
          values.isRegularFile == true, values.isSymbolicLink != true else { return failed }
    let manager = FileManager.default
    let directory = URL.cachesDirectory.appendingPathComponent("DocumentPicker", isDirectory: true)
    let destination = directory.appendingPathComponent(UUID().uuidString + "." + ext)
    do {
      try manager.createDirectory(at: directory, withIntermediateDirectories: true)
      try manager.copyItem(at: source, to: destination)
      let mime = UTType(filenameExtension: (name as NSString).pathExtension)?.preferredMIMEType
        ?? type.preferredMIMEType ?? "application/octet-stream"
      return ["name": name, "uri": destination.absoluteString, "mimeType": mime]
    } catch {
      try? manager.removeItem(at: destination)
      return failed
    }
  }

  static func load(_ drops: [Self], completion: @escaping ([[String: String]]) -> Void) {
    let group = DispatchGroup()
    var files = Array(repeating: [String: String](), count: drops.count)
    for (index, drop) in drops.enumerated() {
      group.enter()
      _ = drop.provider.loadFileRepresentation(forTypeIdentifier: drop.type.identifier) { url, _ in
        let file = drop.stage(url)
        DispatchQueue.main.async {
          files[index] = file
          group.leave()
        }
      }
    }
    group.notify(queue: .main) { completion(files) }
  }
}
