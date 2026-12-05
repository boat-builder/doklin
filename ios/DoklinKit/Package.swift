// swift-tools-version: 5.9
// Everything in the iOS app that is not a view: the engine (the Mac app's
// sync engine and version store, in Rust, behind `Engine`), the markdown
// reader, and the models the views watch. It imports nothing Apple-only, so
// `swift test` runs on a Mac or on Linux.
//
// DoklinPush is the little the app's notification extension needs, and so
// shares with the app: opening a sealed notification, the secret that opens
// it, and what the two tell each other. Nothing of the engine: iOS gives an
// extension 24 MB. What is Apple's own in it (CryptoKit, the Keychain) is
// compiled only where there is one.
//
// The engine is a static library built by scripts/ios-engine.sh, and whoever
// links this package says where it is: Xcode through the app target's
// LIBRARY_SEARCH_PATHS, `swift test` with `-Xlinker -L<repo>/ios/Engine/host`.
import PackageDescription

let package = Package(
    name: "DoklinKit",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "DoklinKit", targets: ["DoklinKit"]),
        .library(name: "DoklinPush", targets: ["DoklinPush"]),
    ],
    targets: [
        .systemLibrary(name: "CDoklinEngine"),
        .target(name: "DoklinPush"),
        .target(
            name: "DoklinKit",
            dependencies: ["CDoklinEngine", "DoklinPush"],
            linkerSettings: [
                .linkedLibrary("doklin_engine_ffi"),
                // What the engine's Rust asks of an Apple system: random bytes.
                .linkedFramework("Security", .when(platforms: [.iOS, .macOS])),
            ]
        ),
        .testTarget(name: "DoklinKitTests", dependencies: ["DoklinKit", "DoklinPush"]),
    ]
)
