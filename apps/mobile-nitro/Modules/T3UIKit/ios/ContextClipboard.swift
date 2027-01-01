internal import Foundation
internal import UIKit

/// apps/mobile's T3ComposerClipboard: copied text that names context chips carries their records,
/// under a type of our own and inside its HTML, which other apps and browsers pass on.
enum ContextClipboard {
  private static let fragmentType = "app.t3.context-fragment"
  private static let htmlType = "public.html"
  private static let textType = "public.utf8-plain-text"
  private static let attributeName = "data-t3-context-fragment"

  struct Contents {
    let text: String
    let fragment: String
    let html: String

    var hasContext: Bool { !fragment.isEmpty || html.contains("\(attributeName)=") }
    /// JS turns a pasted thread link into a chip; packages/shared/src/threadLinks.ts parses them.
    var hasThreadLink: Bool {
      text.contains("t3-thread://v2/") || text.contains("https://app.t3.codes/threads/")
    }
  }

  static func read() -> Contents {
    let board = UIPasteboard.general
    func string(_ type: String) -> String {
      board.data(forPasteboardType: type).flatMap { String(data: $0, encoding: .utf8) } ?? ""
    }
    return Contents(text: board.string ?? "", fragment: string(fragmentType), html: string(htmlType))
  }

  static func write(text: String, fragment: String) {
    var item: [String: Any] = [textType: text]
    if let used = usedRecords(of: fragment, in: text) {
      item[fragmentType] = used.data
      item[htmlType] = html(nil, text: text, attribute: used.attribute)
    }
    UIPasteboard.general.items = [item]
  }

  /// Adds the records to what was just copied, if that is still `expectedText`.
  static func attach(text: String, fragment: String, expectedText: String) {
    let board = UIPasteboard.general
    guard let used = usedRecords(of: fragment, in: text), board.string == expectedText else { return }
    var item = board.items.first ?? [:]
    let existing =
      (item[htmlType] as? Data).flatMap { String(data: $0, encoding: .utf8) } ?? item[htmlType] as? String
    item[textType] = text
    item[fragmentType] = used.data
    item[htmlType] = html(existing, text: text, attribute: used.attribute)
    board.items = [item]
  }

  /// Only the records that `text` names, and the screenshots that belong to them.
  private static func usedRecords(of fragment: String, in text: String) -> (data: Data, attribute: String)? {
    guard var payload = (try? JSONSerialization.jsonObject(with: Data(fragment.utf8))) as? [String: Any],
      let records = payload["records"] as? [[String: Any]]
    else { return nil }
    func id(_ record: [String: Any]) -> String { record["contextId"] as? String ?? "" }
    func isNamed(_ record: [String: Any]) -> Bool { !id(record).isEmpty && text.contains("/\(id(record)))") }
    let named = records.filter(isNamed)
    guard !named.isEmpty else { return nil }
    let screenshots = Set(named.compactMap { $0["screenshotContextId"] as? String })
    payload["records"] = named + records.filter { screenshots.contains(id($0)) && !isNamed($0) }
    guard let data = try? JSONSerialization.data(withJSONObject: payload),
      let attribute = String(data: data, encoding: .utf8)?
        .addingPercentEncoding(withAllowedCharacters: .alphanumerics)
    else { return nil }
    return (data, attribute)
  }

  private static func html(_ existing: String?, text: String, attribute: String) -> Data {
    let marker = "\(attributeName)=\"\(attribute)\""
    guard let existing, !existing.isEmpty else {
      let escaped = text.replacingOccurrences(of: "&", with: "&amp;")
        .replacingOccurrences(of: "<", with: "&lt;").replacingOccurrences(of: ">", with: "&gt;")
      return Data("<pre \(marker)>\(escaped)</pre>".utf8)
    }
    if let tag = existing.range(of: #"<html(?=[\s>])"#, options: [.regularExpression, .caseInsensitive]) {
      return Data(existing.replacingCharacters(in: tag, with: "\(existing[tag]) \(marker)").utf8)
    }
    return Data("<div \(marker)>\(existing)</div>".utf8)
  }
}
