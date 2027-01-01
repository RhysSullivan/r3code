import CryptoKit
import Foundation
import Security

/// What the installed app is made of. `scripts/update-build-info.ts` writes it into the app, whose signature covers it.
public struct BuildInfo: Codable, Equatable {
  /// The name the server knows the built-in JavaScript by, so that it can make a patch from it.
  public let id: String
  /// Names what JavaScript can call in this app. An update for another one never runs here.
  public let runtimeVersion: String
  /// The framework compiled into the app. An update either carries its own or needs exactly this one.
  public let framework: String
  /// Milliseconds since 1970. An update from before the build is older than what is built in.
  public let builtAt: Double
  public let url: String
  /// The certificate of the update key, as base64 of its DER form.
  public let certificate: String
  /// The pictures and fonts in the app's catalog, by name.
  public let assets: [String]

  public init(
    id: String, runtimeVersion: String, framework: String, builtAt: Double, url: String,
    certificate: String, assets: [String]
  ) {
    self.id = id
    self.runtimeVersion = runtimeVersion
    self.framework = framework
    self.builtAt = builtAt
    self.url = url
    self.certificate = certificate
    self.assets = assets
  }

  public static func read(from file: URL) -> BuildInfo? {
    guard let data = try? Data(contentsOf: file) else { return nil }
    return try? JSONDecoder().decode(BuildInfo.self, from: data)
  }
}

/// The signed description of an update.
public struct Release: Codable, Equatable {
  public struct File: Codable, Equatable {
    /// The file's name on the device, such as `nitro_image_….png`. It carries the scale: `name@3x.png`.
    public let key: String
    public let url: String
    /// SHA-256 in base64url without padding.
    public let hash: String
    public let size: Int
  }

  public let id: String
  public let createdAt: String
  public let runtimeVersion: String
  public let framework: String?
  public let commit: String?
  public let launchAsset: File
  public let assets: [File]

  /// Milliseconds since 1970, or nothing for a date that nobody can compare.
  public var time: Double? {
    let format = ISO8601DateFormatter()
    format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return format.date(from: createdAt).map { ($0.timeIntervalSince1970 * 1000).rounded() }
  }
}

public enum UpdateError: Error, Equatable {
  case server(Int)
  case badSignature
  /// It is signed, but not for this app, or older than what is here.
  case notForThisApp(String)
  case damaged(String)
}

/// Reads a manifest only after its signature proved who wrote it.
public struct Verifier {
  private let key: SecKey

  public init?(certificate: String) {
    guard let der = Data(base64Encoded: certificate),
      let certificate = SecCertificateCreateWithData(nil, der as CFData),
      let key = SecCertificateCopyKey(certificate)
    else { return nil }
    self.key = key
  }

  /// `header` is the server's `expo-signature`, such as `sig="…", keyid="root", alg="rsa-v1_5-sha256"`.
  public func release(body: Data, header: String) throws -> Release {
    guard let start = header.range(of: "sig=\""),
      let end = header.range(of: "\"", range: start.upperBound..<header.endIndex),
      let signature = Data(base64Encoded: String(header[start.upperBound..<end.lowerBound])),
      SecKeyVerifySignature(
        key, .rsaSignatureMessagePKCS1v15SHA256, body as CFData, signature as CFData, nil)
    else { throw UpdateError.badSignature }
    return try JSONDecoder().decode(Release.self, from: body)
  }
}

public func updateHash(_ data: Data) -> String {
  Data(SHA256.hash(data: data)).base64EncodedString()
    .replacingOccurrences(of: "+", with: "-")
    .replacingOccurrences(of: "/", with: "_")
    .replacingOccurrences(of: "=", with: "")
}
