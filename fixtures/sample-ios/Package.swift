// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "SampleApp",
    platforms: [.iOS(.v15)],
    dependencies: [
        .package(url: "https://github.com/apple/swift-nio.git", from: "2.0.0"),
    ],
    targets: [
        .target(name: "SampleApp", dependencies: [.product(name: "NIO", package: "swift-nio")]),
    ]
)
