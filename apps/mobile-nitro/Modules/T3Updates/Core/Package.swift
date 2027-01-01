// swift-tools-version: 6.0

import PackageDescription

// What decides which JavaScript runs, without UIKit or Nitro, so `swift test` covers it on a Mac.
let package = Package(
  name: "T3UpdatesCore",
  platforms: [.iOS(.v16), .macOS(.v13)],
  products: [.library(name: "T3UpdatesCore", targets: ["T3UpdatesCore"])],
  targets: [
    .target(name: "T3BsPatch", linkerSettings: [.linkedLibrary("bz2")]),
    .target(
      name: "T3UpdatesCore",
      dependencies: ["T3BsPatch"],
      swiftSettings: [.swiftLanguageMode(.v5)]
    ),
    .testTarget(
      name: "T3UpdatesCoreTests",
      dependencies: ["T3UpdatesCore"],
      swiftSettings: [.swiftLanguageMode(.v5)]
    ),
  ]
)
