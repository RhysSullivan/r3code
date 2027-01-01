import Foundation
import T3BsPatch

/// Asks the update server and fetches what it offers. It speaks the protocol of Expo Updates, like the app of today.
public final class UpdateClient: @unchecked Sendable {
  public typealias Transport = (URLRequest) async throws -> (Data, HTTPURLResponse)

  private let store: UpdateStore
  /// The JavaScript that is built in, for a patch from it.
  private let builtInCode: URL
  private let transport: Transport

  public init(store: UpdateStore, builtInCode: URL, transport: @escaping Transport = UpdateClient.http) {
    self.store = store
    self.builtInCode = builtInCode
    self.transport = transport
  }

  public static let http: Transport = { request in
    let (data, response) = try await URLSession.shared.data(for: request)
    guard let response = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
    return (data, response)
  }

  private struct Offer {
    let release: Release
    let body: Data
    let header: String
  }

  private var runningId: String { store.current?.release.id ?? store.build.id }

  private func ask() async throws -> Offer? {
    guard let url = URL(string: store.build.url + "/manifest") else { throw URLError(.badURL) }
    var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30)
    request.setValue("ios", forHTTPHeaderField: "expo-platform")
    request.setValue(store.build.runtimeVersion, forHTTPHeaderField: "expo-runtime-version")
    request.setValue(runningId.lowercased(), forHTTPHeaderField: "expo-current-update-id")
    let (body, response) = try await transport(request)
    if response.statusCode == 204 { return nil }
    guard response.statusCode == 200 else { throw UpdateError.server(response.statusCode) }
    let header = response.value(forHTTPHeaderField: "expo-signature") ?? ""
    guard let release = try store.accept(body: body, header: header) else { return nil }
    return Offer(release: release, body: body, header: header)
  }

  /// Whether the server has an update for this app.
  public func check() async throws -> Bool {
    try await ask() != nil
  }

  /// Fetches the newest update and makes it the next one to run. Whether there is one waiting now.
  public func fetch() async throws -> Bool {
    guard let offer = try await ask() else { return false }
    let release = offer.release
    if store.has(release) { return true }
    var files = [(UpdateStore.codeFile, try await code(of: release))]
    for file in store.missing(release) { files.append((file.key, try await whole(file))) }
    try store.install(release, body: offer.body, header: offer.header, files: files)
    return true
  }

  private func request(_ file: Release.File) throws -> URLRequest {
    // The signature covers the address, but it still has to be our server.
    guard file.url.hasPrefix(store.build.url + "/assets/"), let url = URL(string: file.url)
    else { throw UpdateError.damaged(file.key) }
    return URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 60)
  }

  private func whole(_ file: Release.File) async throws -> Data {
    let (data, response) = try await transport(try request(file))
    guard response.statusCode == 200 else { throw UpdateError.server(response.statusCode) }
    guard updateHash(data) == file.hash else { throw UpdateError.damaged(file.key) }
    return data
  }

  /// As a patch to what runs now, if the server has one, else the whole file.
  private func code(of release: Release) async throws -> Data {
    let file = release.launchAsset
    let base = store.current?.code ?? builtInCode
    var request = try request(file)
    request.setValue("bsdiff", forHTTPHeaderField: "A-IM")
    request.setValue(runningId.lowercased(), forHTTPHeaderField: "expo-current-update-id")
    request.setValue(release.id.lowercased(), forHTTPHeaderField: "expo-requested-update-id")
    let (data, response) = try await transport(request)
    switch response.statusCode {
    case 200 where updateHash(data) == file.hash:
      return data
    case 226:
      if let old = try? Data(contentsOf: base, options: .mappedIfSafe),
        let made = applyPatch(data, to: old, size: file.size), updateHash(made) == file.hash
      {
        return made
      }
      return try await whole(file)
    case 200:
      throw UpdateError.damaged(file.key)
    default:
      throw UpdateError.server(response.statusCode)
    }
  }
}

/// Nothing if the patch is damaged or makes a file of another size.
func applyPatch(_ patch: Data, to old: Data, size: Int) -> Data? {
  guard size > 0 else { return nil }
  var made = Data(count: size)
  let result = made.withUnsafeMutableBytes { target in
    old.withUnsafeBytes { source in
      patch.withUnsafeBytes { patch in
        guard let target = target.bindMemory(to: UInt8.self).baseAddress,
          let source = source.bindMemory(to: UInt8.self).baseAddress,
          let bytes = patch.bindMemory(to: UInt8.self).baseAddress
        else { return Int32(-1) }
        return t3_bspatch(source, old.count, bytes, patch.count, target, size)
      }
    }
  }
  return result == 0 ? made : nil
}
