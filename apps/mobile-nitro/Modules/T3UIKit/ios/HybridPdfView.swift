internal import Foundation
internal import NitroModules
internal import NitroUIRenderer
internal import PDFKit
internal import UIKit

final class HybridPdfView: HybridPdfViewSpec {
  typealias AllowedChildrenType = Never

  let view = PdfHostView()
  let layoutNode = LayoutNode()
  var parentReference: (any HybridViewSpec)?
  var gestureRecognizers: [any HybridGestureRecognizerSpec] = []

  var url: String = ""
  var password: String = ""
  var initialPage: Double = 1

  private var loadedURL = ""
  private var appliedPassword = ""

  func afterUpdate() throws {
    if url != loadedURL {
      loadedURL = url
      appliedPassword = password
      view.load(urlString: url, password: password, initialPage: Int(initialPage))
    } else if password != appliedPassword {
      appliedPassword = password
      view.unlock(password: password, initialPage: Int(initialPage))
    }
  }

  func setOnLoadEnd(listener: (any Callback<(Double), Void>)?) throws {
    view.onLoadEnd = listener
  }

  func setOnPasswordRequired(listener: (any Callback<(Bool), Void>)?) throws {
    view.onPasswordRequired = listener
  }

  func setOnError(listener: (any Callback<(String), Void>)?) throws {
    view.onError = listener
  }

  func setOnLinkPress(listener: (any Callback<(String), Void>)?) throws {
    view.onLinkPress = listener
  }
}

final class PdfHostView: UIView, PDFViewDelegate {
  private let pdfView = PDFView()
  private var downloadTask: URLSessionDownloadTask?
  /// PDFKit reads pages from it while the document is shown, so a large PDF stays on disk.
  private var downloadedFile: URL?
  private var lockedDocument: PDFDocument?
  private var loadGeneration: UInt64 = 0

  var onLoadEnd: (any Callback<(Double), Void>)?
  var onPasswordRequired: (any Callback<(Bool), Void>)?
  var onError: (any Callback<(String), Void>)?
  var onLinkPress: (any Callback<(String), Void>)?

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundColor = .clear
    pdfView.autoScales = true
    pdfView.displayMode = .singlePageContinuous
    pdfView.displayDirection = .vertical
    pdfView.backgroundColor = .clear
    pdfView.delegate = self
    addSubview(pdfView)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  deinit {
    downloadTask?.cancel()
    removeDownloadedFile()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    pdfView.frame = bounds
  }

  func load(urlString: String, password: String, initialPage: Int) {
    downloadTask?.cancel()
    downloadTask = nil
    lockedDocument = nil
    pdfView.document = nil
    removeDownloadedFile()
    loadGeneration &+= 1
    let generation = loadGeneration

    guard !urlString.isEmpty, let url = URL(string: urlString) else { return }

    if url.isFileURL {
      DispatchQueue.global(qos: .userInitiated).async { [weak self] in
        let readable = FileManager.default.isReadableFile(atPath: url.path)
        DispatchQueue.main.async {
          guard let self, self.loadGeneration == generation else { return }
          guard readable else {
            self.onError?.callAndForget("Could not read PDF file.")
            return
          }
          self.openDocument(at: url, password: password, initialPage: initialPage)
        }
      }
      return
    }

    let task = URLSession.shared.downloadTask(with: url) { [weak self] location, response, error in
      // The system deletes the download as soon as this returns.
      let file = location.flatMap { location -> URL? in
        let kept = FileManager.default.temporaryDirectory
          .appendingPathComponent("t3-pdf-\(UUID().uuidString).pdf")
        return (try? FileManager.default.moveItem(at: location, to: kept)) == nil ? nil : kept
      }
      DispatchQueue.main.async {
        guard let self, self.loadGeneration == generation else {
          if let file { try? FileManager.default.removeItem(at: file) }
          return
        }
        self.downloadedFile = file
        if let error = error as NSError?, error.code == NSURLErrorCancelled { return }
        if let http = response as? HTTPURLResponse, http.statusCode >= 400 {
          self.onError?.callAndForget("HTTP \(http.statusCode)")
          return
        }
        guard let file, error == nil else {
          self.onError?.callAndForget(error?.localizedDescription ?? "Could not download PDF.")
          return
        }
        self.openDocument(at: file, password: password, initialPage: initialPage)
      }
    }
    downloadTask = task
    task.resume()
  }

  func unlock(password: String, initialPage: Int) {
    guard let document = lockedDocument else { return }
    guard !password.isEmpty else {
      onPasswordRequired?.callAndForget(false)
      return
    }
    if document.unlock(withPassword: password) {
      lockedDocument = nil
      present(document: document, initialPage: initialPage)
    } else {
      onPasswordRequired?.callAndForget(true)
    }
  }

  private func removeDownloadedFile() {
    guard let downloadedFile else { return }
    try? FileManager.default.removeItem(at: downloadedFile)
    self.downloadedFile = nil
  }

  private func openDocument(at file: URL, password: String, initialPage: Int) {
    guard let document = PDFDocument(url: file) else {
      onError?.callAndForget("The PDF could not be opened. It may be damaged.")
      return
    }
    if document.isLocked {
      if !password.isEmpty && document.unlock(withPassword: password) {
        present(document: document, initialPage: initialPage)
      } else {
        lockedDocument = document
        onPasswordRequired?.callAndForget(!password.isEmpty)
      }
      return
    }
    present(document: document, initialPage: initialPage)
  }

  private func present(document: PDFDocument, initialPage: Int) {
    pdfView.document = document
    pdfView.autoScales = true
    let count = document.pageCount
    if count > 0 {
      let targetIndex = max(0, min(count - 1, initialPage - 1))
      if let page = document.page(at: targetIndex) {
        pdfView.go(to: page)
      }
    }
    onLoadEnd?.callAndForget(Double(count))
  }

  func pdfViewWillClick(onLink sender: PDFView, with url: URL) {
    if let onLinkPress {
      onLinkPress.callAndForget(url.absoluteString)
      return
    }
    if let scheme = url.scheme?.lowercased(), ["http", "https", "mailto"].contains(scheme) {
      UIApplication.shared.open(url)
    }
  }
}
